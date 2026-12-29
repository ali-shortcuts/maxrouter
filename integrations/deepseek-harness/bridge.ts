import { createHash, randomUUID } from "node:crypto"
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk, ToolCallId } from "@deepseek-ai/dsh-llm"
import type { HarnessChat, HarnessMessage, HarnessTool } from "maxrouter/harness"

// MaxRouter rename: maxrouter-* are the primary routes; multiverse-*
// remain accepted compatibility aliases for existing DSH profiles.
// Both spellings of the unsuffixed route name slot 1 exactly (never
// the active account), mirroring parseProviderRoute/resolveProviderRoute
// in src/browser/host-accounts.mjs: in registry mode a missing or
// disabled slot 1 fails precisely instead of falling back.
// Registering both aliases of one site's default route is rejected
// (validateProviderRoutes). Per-account routes are
// maxrouter-<site>--<accountId> (stable account UUID only, never a
// label/email/profile reference; no multiverse-* account alias exists
// because later accounts postdate the rename). DeepSeek Chat likewise
// postdates the rename, so it has only the maxrouter-deepseek route
// and no invented multiverse-deepseek legacy alias. Conversation/agent
// identity is canonical per site+account (see
// canonicalIdentityProvider), so switching spellings mid-task keeps the
// same checkpoint and website tab, while two accounts never share one.
const PROVIDER_SITES = Object.freeze({
  "maxrouter-duckai": "duckai",
  "maxrouter-g4f": "g4f",
  "maxrouter-askai": "askai",
  "maxrouter-t3-chat": "t3-chat",
  "maxrouter-gemma": "gemma",
  "maxrouter-infinall": "infinall",
  "maxrouter-arena": "arena",
  "maxrouter-deepseek": "deepseek",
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
  "maxrouter-deepseek": "MaxRouter · DeepSeek Chat",
  "multiverse-arena": "MaxRouter · Arena",
} as const)

export type MaxRouterProvider = keyof typeof PROVIDER_SITES
/** Pre-rename type name, kept as a compatibility alias. */
export type MultiverseProvider = MaxRouterProvider
export type MaxRouterSite = typeof PROVIDER_SITES[MaxRouterProvider]
/** Pre-rename type name, kept as a compatibility alias. */
export type MultiverseSite = MaxRouterSite

const ACCOUNT_ROUTE =
  /^maxrouter-(duckai|g4f|askai|t3-chat|gemma|infinall|arena|deepseek)--([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/
export const ACCOUNT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** Parsed DSH provider route: site plus explicit account, if any.
 * The unsuffixed routes carry `slot: 1` (they name slot 1 exactly,
 * never the active account); per-account routes name their account
 * ID and carry no slot claim. */
export interface ProviderRoute {
  site: MaxRouterSite
  accountId: string | null
  slot?: 1
  legacy: boolean
}

export function providerRoute(provider: string): ProviderRoute {
  if (typeof provider === "string" && Object.hasOwn(PROVIDER_SITES, provider)) {
    return {
      site: PROVIDER_SITES[provider as MaxRouterProvider],
      accountId: null,
      slot: 1,
      legacy: provider.startsWith("multiverse-"),
    }
  }
  const account = typeof provider === "string" ? ACCOUNT_ROUTE.exec(provider) : null
  if (account)
    return { site: account[1] as MaxRouterSite, accountId: account[2], legacy: false }
  throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
}

export function providerName(provider: string): string {
  const route = providerRoute(provider)
  const base = PROVIDER_NAMES[`maxrouter-${route.site}` as MaxRouterProvider]
  // The adapter replaces this with the account label from the registry
  // when it has one; the pure bridge knows only the stable ID, so it
  // shows a short ID suffix rather than inventing a label.
  return route.accountId ? `${base} · account ${route.accountId.slice(0, 8)}` : base
}

export function siteForProvider(provider: string): MaxRouterSite {
  return providerRoute(provider).site
}

/** Explicit account ID named by a per-account route, else null.
 * Null on an unsuffixed route does NOT mean the active account:
 * that route names slot 1 exactly (see providerRoute().slot) and
 * must be resolved against slot 1, failing when it is missing or
 * disabled. */
export function accountForProvider(provider: string): string | null {
  return providerRoute(provider).accountId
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
 * DeepSeek Chat has no legacy route; it uses the same internal
 * identity form for uniformity, which is never a registerable route.
 */
function canonicalIdentityProvider(site: MaxRouterSite, accountId?: string | null): string {
  // Account-scoped identity: the same DSH Session on two accounts of
  // one site is two website conversations/checkpoints, never one
  // shared tab. The no-account form is byte-identical to the shipped
  // legacy identity, so existing checkpoints keep matching.
  return accountId ? `multiverse-${site}--${accountId}` : `multiverse-${site}`
}

interface ProjectedMessage {
  text: string
  toolCall?: { id: string; name: string; arguments: string }
}

function projectMessage(message: GenerateOptions["messages"][number]): ProjectedMessage {
  // Mutated host shapes fail coded, never as a bare TypeError: a
  // non-object message/block or non-string text is invalid history,
  // not a runtime crash the host cannot classify.
  if (!message || typeof message !== "object" || Array.isArray(message))
    throw new Error("INVALID_MESSAGES")
  // Some host builds carry plain string content; that is one text
  // block, not empty history. Anything else non-array fails below
  // as empty/invalid exactly as before.
  const blocks = Array.isArray(message.content) ? message.content
    : typeof message.content === "string"
      ? [{ type: "text", text: message.content }] : []
  const texts: string[] = []
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = []
  for (const block of blocks) {
    if (!block || typeof block !== "object" || Array.isArray(block))
      throw new Error("INVALID_MESSAGES")
    if (block.type === "text") {
      if (typeof block.text !== "string") throw new Error("INVALID_MESSAGES")
      texts.push(block.text)
    }
    else if (block.type === "reasoning") continue
    else if (block.type === "tool-call") {
      if (typeof block.id !== "string" || !block.id
        || typeof block.name !== "string" || !block.name
        || typeof block.arguments !== "string")
        throw new Error("BROWSER_TOOL_HISTORY_INVALID")
      toolCalls.push({ id: block.id, name: block.name, arguments: block.arguments })
    }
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
const MAX_TOOL_COUNT = 128

function openAiTools(tools: GenerateOptions["tools"]): HarnessTool[] | undefined {
  if (tools === undefined || tools === null) return undefined
  if (!Array.isArray(tools)) throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
  if (tools.length === 0) return undefined
  if (tools.length > MAX_TOOL_COUNT) throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
  const seen = new Set<string>()
  return tools.map((tool) => {
    // Same contract as the shared bridge layer (normalizeToolRequest):
    // parameters is a plain object whose type is "object" or omitted
    // (the redundant type some hosts leave out), names are unique
    // bounded identifiers, description is text when present. Anything
    // else fails closed here instead of after a browser launch.
    const parameters = tool && typeof tool === "object" && !Array.isArray(tool)
      ? tool.parameters : null
    if (!tool || typeof tool !== "object" || Array.isArray(tool)
      || typeof tool.name !== "string"
      || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || seen.has(tool.name)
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

/**
 * Precise refusal for an empty/whitespace final user turn (H54-2):
 * dropping it made the PREVIOUS user turn the final one, so the
 * runtime re-dispatched an already-answered turn (duplicate send).
 * Nothing is sent; the exact code/stage/next step name the fix.
 */
export function emptyFinalUserTurnError(): Error & {
  code: string; innerStage: string; dispatchAttempted: false;
  dispatched: false; notDispatched: true; nextStep: string
} {
  return Object.assign(new Error("BROWSER_USER_TURN_REQUIRED"), {
    code: "BROWSER_USER_TURN_REQUIRED",
    innerStage: "request-user-turn",
    dispatchAttempted: false as const,
    dispatched: false as const,
    notDispatched: true as const,
    nextStep: "send a non-empty user message in this Session; "
      + "nothing was sent and the previous user turn was not resent",
  })
}

/**
 * Convert DSH history and schemas to the bounded browser bridge's
 * OpenAI-shaped request. `resolvedAccountId` is the adapter-resolved
 * slot-1 account for an unsuffixed route in registry mode (never
 * the active account; the adapter gates missing/disabled slot 1
 * before this is called); an explicit per-account route names its
 * own. A mismatch between the two fails closed instead of silently
 * routing to either account.
 */
export function browserChatRequest(
  options: GenerateOptions,
  resolvedAccountId?: string | null,
): HarnessChat {
  if (!options || typeof options !== "object" || Array.isArray(options)
    || !Array.isArray(options.messages)
    || (options.system !== undefined && options.system !== null
      && typeof options.system !== "string"))
    throw new Error("INVALID_MESSAGES")
  const route = providerRoute(options.provider)
  const site = route.site
  if (resolvedAccountId !== undefined && resolvedAccountId !== null
    && !ACCOUNT_ID_PATTERN.test(resolvedAccountId))
    throw new Error("BROWSER_ACCOUNT_INVALID")
  if (route.accountId && resolvedAccountId && route.accountId !== resolvedAccountId)
    throw new Error("BROWSER_ACCOUNT_MODEL_MISMATCH")
  const accountId = route.accountId ?? resolvedAccountId ?? null
  let tools = openAiTools(options.tools)
  // A host toolChoice is a dispatch instruction, never silently
  // dropped: "none" must not offer schemas, a forced name must name
  // an offered tool. Forward the exact shape; the shared bridge
  // layer re-validates it before any website turn.
  const rawChoice = (options as unknown as Record<string, unknown>).toolChoice
  let toolChoice: HarnessChat["toolChoice"]
  if (rawChoice !== undefined && rawChoice !== null) {
    const offered = new Set((tools ?? []).map((tool) => tool.function.name))
    const named = rawChoice && typeof rawChoice === "object"
      && !Array.isArray(rawChoice)
      && (rawChoice as { type?: unknown }).type === "function"
      ? ((rawChoice as { function?: { name?: unknown } }).function?.name
        ?? (rawChoice as { name?: unknown }).name)
      : undefined
    if (rawChoice === "auto" || rawChoice === "none"
      || rawChoice === "required")
      toolChoice = rawChoice
    else if (typeof named === "string" && offered.has(named))
      toolChoice = rawChoice as HarnessChat["toolChoice"]
    else throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
  }
  // "none" offers no schemas at all (and needs no session identity
  // for tools it will never use); the choice itself still forwards.
  if (toolChoice === "none") tools = undefined
  // "required" with no offered tool can never be honoured; refuse
  // precisely instead of forwarding an unsatisfiable instruction.
  if (toolChoice === "required" && !tools?.length)
    throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
  const hasHistory = options.messages.some((message) =>
    message && typeof message === "object"
    && (message.role === "assistant" || message.role === "tool"))
  // A blank SessionId is no identity: parent, child (subagent) and sibling
  // Sessions are isolated only by their exact, non-blank SessionId.
  // A present-but-non-string SessionId is no identity either:
  // String() coercion would merge every object session into the
  // one "[object Object]" conversation (and 42 into "42").
  const sessionKey = typeof options.sessionId === "string"
    && options.sessionId.trim() ? options.sessionId : null
  if ((tools?.length || hasHistory) && !sessionKey) throw new Error("BROWSER_SESSION_ID_REQUIRED")

  const messages: HarnessMessage[] = []
  if (options.system?.trim()) messages.push({ role: "system", content: options.system })
  // The final actionable turn is the last user/tool message: trailing
  // system/developer/assistant entries carry no new instruction. An
  // empty final USER turn refuses precisely (H54-2) instead of being
  // dropped, which left the previous user turn final and re-sent it.
  // An empty user turn earlier in history, superseded by a later
  // user/tool turn, still drops as before; a tool-result final turn
  // (empty results included) is unchanged.
  let finalActionable = -1
  options.messages.forEach((message, index) => {
    if (message && typeof message === "object"
      && (message.role === "user" || message.role === "tool"))
      finalActionable = index
  })
  for (const [index, message] of options.messages.entries()) {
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
      if (typeof message.toolCallId !== "string" || !message.toolCallId)
        throw new Error("BROWSER_TOOL_HISTORY_INVALID")
      messages.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: projected.text,
        ...(message.isError ? { is_error: true } : {}),
      })
    } else if (message.role === "system" || message.role === "developer" || message.role === "user" || message.role === "assistant") {
      // Empty projections carry no website-visible turn: an empty system
      // message means "no system prompt" in DSH, tool-addition/removal
      // developer messages only restate the complete tool list this adapter
      // always sends, and reasoning-only assistant history is not site text.
      // The one exception is the final user turn (H54-2, above): empty
      // there is a refusal, never a fallback to an earlier user turn.
      if (!projected.text.trim()) {
        if (message.role === "user" && index === finalActionable)
          throw emptyFinalUserTurnError()
        continue
      }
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
  const identityProvider = canonicalIdentityProvider(site, accountId)
  const conversationId = sessionKey
    ? createHash("sha256").update(`${identityProvider}\0${sessionKey}`).digest("hex")
    : randomUUID()
  return {
    site,
    ...(accountId ? { account: accountId } : {}),
    model: options.model,
    messages,
    conversationId,
    agent: `deepseek-harness:${identityProvider}`,
    ...(tools ? { tools, parallelToolCalls: false } : {}),
    ...(toolChoice !== undefined ? { toolChoice } : {}),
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

/** Sanitized Arena routing record (provider.mjs sanitizedArenaRouting shape). */
export interface ArenaRoutingSummary {
  action: string
  code: string | null
  targetSection: string | null
  dispatchAllowed: boolean
  substitution: string
  announcement: string | null
  sectionSwitch?: {
    state: string; from: string | null; to: string | null
    announced: boolean; fixture: boolean
  }
}

export type BrowserBridgeResult =
  | { text: string; toolCall?: never; guardDecision?: GuardDecisionSummary | null; guardEscalations?: GuardEscalationNote[]; arenaRouting?: ArenaRoutingSummary }
  | { text: string; toolCall: { id: string; type: "function"; function: { name: string; arguments: string } }; guardDecision?: GuardDecisionSummary | null; guardEscalations?: GuardEscalationNote[]; arenaRouting?: ArenaRoutingSummary }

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
  const keys = providers.map((provider) => {
    const route = providerRoute(provider)
    return `${route.site}\0${route.accountId ?? ""}`
  })
  // One slot-1 route per site (maxrouter-gemma plus its
  // multiverse-gemma alias would double-register the same slot 1),
  // plus any number of distinct per-account routes.
  if (new Set(keys).size !== keys.length) throw new Error("BROWSER_PROVIDER_CONFIG_INVALID")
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
 * here as structured toolOptIn state (tools untested, owner
 * enabled), never a tier claim and never a display-name suffix.
 * Absent flags/opt-in read as untested, never as a capability.
 */
export interface CatalogEntry {
  id: string
  name: string
  legacyId?: string
  /** Verified scoped identity from the harness (site/mode/modality/
   * provider/value/kind). Required before an Arena row may carry a
   * tool claim: only named Chat+Text/Code identities are agent
   * candidates; absent/mismatched identity proves no section. */
  identity?: {
    site: string; mode: string | null; modality: string | null
    provider: string | null; value?: string; kind?: string
    accountId?: string
  }
  modelTestFlags?: ModelTestFlags
  /** Explicit host-projection boolean from the harness: false
   * unless validated L4+ flags or a labelled live owner opt-in.
   * An explicit false outranks any flag/opt-in claim on the same
   * row (contradictory evidence fails closed); absent is the
   * legacy shape and the validated flags decide. */
  tool_call?: boolean
  toolOptIn?: {
    modelId: string
    acknowledged?: string
    issuedAt?: number
    expiresAt?: number
    revoked?: boolean
  }
}

// ui2- on the legacy entry, ui3- when the harness has an account
// registry (the unsuffixed route names slot 1 exactly, so DSH
// lists/selects slot 1's exact ui3 identities there regardless of
// which account is active; a stored selection for another account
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
interface ValidatedFlags {
  level: number
  failed: boolean
  repairAssisted: boolean
  expiresAt: number | null
}

/** Strictly validated model-test flags, or the untested baseline. */
function validatedFlags(entry: CatalogEntry, now: number): ValidatedFlags {
  const baseline: ValidatedFlags =
    { level: -1, failed: false, repairAssisted: false, expiresAt: null }
  const flags = entry.modelTestFlags
  if (!flags || typeof flags !== "object" || Array.isArray(flags)
    || Object.keys(flags).some((key) => !FLAG_KEYS.has(key))
    || !Number.isInteger(flags.level) || flags.level < -1 || flags.level > 5)
    return baseline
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
  if (!consistent) return baseline
  return {
    level: candidate,
    failed: flags.failed === true,
    repairAssisted: flags.repairAssisted,
    expiresAt: candidate >= 0 ? flags.expiresAt : null,
  }
}

/** Display bound every catalogue name is truncated to upstream. */
const DISPLAY_NAME_BOUND = 200

/**
 * True when a label sits at/past the display bound after the same
 * control/bidi collapse displayName applies, so a Router/Auto tail
 * could have been truncated away unseen (H57-2).
 */
function arenaLabelAtDisplayBound(label: string): boolean {
  const collapsed = stripCapabilitySuffixMirror(label)
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim()
  return collapsed.length >= DISPLAY_NAME_BOUND
}

/** Mirror of arenaToolClaimEligible (model-identity.mjs): Arena tool
 * claims need a named Chat+Text/Code identity on the Arena route. */
function toolClaimEligible(entry: CatalogEntry, site: string): boolean {
  // Mirror: only the seven other reviewed sites are unaffected;
  // an explicit unknown site fails closed, never reads as
  // non-Arena (empty stays the legacy unspecified-site call).
  if (site !== "arena")
    return site === "" || ["duckai", "g4f", "askai", "t3-chat",
      "gemma", "infinall", "deepseek"].includes(site)
  const identity = entry.identity
  if (!identity || identity.site !== "arena") return false
  const norm = (v: unknown): string => typeof v === "string"
    ? v.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ") : ""
  if (norm(identity.mode) !== "chat") return false
  if (!["text", "code"].includes(norm(identity.modality))) return false
  // A kind claim never overrides the label in the same record
  // (mirroring arenaToolClaimEligible): kind:"named" beside a
  // router display name/value is forged/drifted and fails closed.
  // Each label is judged on its own, so an exact "Auto" or a
  // "-max" tier in the display name counts even when the UI value
  // is opaque; our own capability suffixes are stripped first so
  // a re-projected "Auto (L4 tool proven)" cannot hide the label.
  if (identity.kind !== undefined && identity.kind !== "named")
    return false
  const stripSuffixes = (name: string): string =>
    stripCapabilitySuffixMirror(name.trim()).trim()
  const labels = [stripSuffixes(entry.name ?? ""),
    stripSuffixes(identity.value ?? "")]
  // H57-2: catalogue names reach this face already bounded to the
  // 200-char display limit, so a label at (or past) that bound may
  // have had a trailing Router/Auto/-max tail truncated away before
  // it got here; the visible prefix cannot prove a named identity.
  // Fail closed for tool claims (plain chat is unaffected) instead
  // of letting a hidden router label ride an L4/opt-in claim.
  if (labels.some((label) => arenaLabelAtDisplayBound(label)))
    return false
  return labels.every((label) =>
    !/(\bmaxrouter\d*\b|\brouters?\d*\b)/i.test(label)
    && !/[A-Za-z0-9]Router\d*\b/.test(label)
    && !/[a-z0-9][\s_\-–—·•|/,:;()[\]]+max[)\].,;:!?]*$/i.test(label.trim())
    && !/^[\s(\[]*auto[\s)\].,;:!?]*$/i.test(label.trim()))
}

// Suffixes any host face ever emits (mirrored from
// CAPABILITY_SUFFIXES in src/browser/model-identity.mjs; keep in
// sync). A website-controlled catalogue name can carry our own
// suffix text (once or stacked, either family) to forge a claim or
// hide a router label; strip it so the name stays the exact site
// label, mirroring index.mjs.
const CAPABILITY_SUFFIXES = [
  " · tool marker failed — retest to re-enable",
  " · continuation proven (L3) · tools untested (owner enabled)",
  " · answers proven (L2) · tools untested (owner enabled)",
  " · tools untested (owner enabled)",
  " · tool marker proven (L4)",
  " · tool marker observed (not L4-tested)",
  " · tool marker failed",
  " · continuation proven (L3)",
  " · answers proven (L2)",
  " · untested",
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

// Mirror of stripCapabilitySuffix (model-identity.mjs), matching
// included: case-insensitive and spacing/punctuation tolerant
// (cycle 62 H61-4), so "Auto  ·  tool marker proven (L4)",
// "Auto·tool-marker proven [L4]." and "Auto ( untested )" render
// as the same forged claim and cannot hide the Auto / -max /
// router label from the end-anchored rules. The suffix words must
// all appear in order behind a real separator; only separators
// and trailing punctuation may vary.
const SUFFIX_SEPARATOR = "[\\s\\u00b7\\u2022|/,:;()\\[\\]{}<>+\\-\\u2013\\u2014_]*"
const CAPABILITY_SUFFIX_PATTERNS = CAPABILITY_SUFFIXES.map((suffix) => {
  const words = suffix.match(/[A-Za-z0-9]+/g) ?? []
  const body = words.join(SUFFIX_SEPARATOR)
  return {
    attached: new RegExp(
      `^(.*?)[\\s\\u00b7\\u2022|/,:;()\\[\\]{}<>+\\-\\u2013\\u2014_]+${body}[\\s.)\\].,;:!?]*$`, "i"),
    bare: new RegExp(
      `^[\\s\\u00b7\\u2022|/,:;()\\[\\]{}<>+\\-\\u2013\\u2014_]*${body}[\\s.)\\].,;:!?]*$`, "i"),
  }
})
function stripCapabilitySuffixMirror(name: string): string {
  let stripped = name
  for (;;) {
    let next: string | null = null
    for (const pattern of CAPABILITY_SUFFIX_PATTERNS) {
      const attached = stripped.match(pattern.attached)
      if (attached && attached[1].trim()) { next = attached[1]; break }
      if (pattern.bare.test(stripped)) { next = ""; break }
    }
    if (next === null) return stripped
    stripped = next
  }
}

function displayName(entry: CatalogEntry, now: number, site: string): string {
  // Website-controlled name: strip our suffix text, then collapse
  // control characters/bidi overrides that could forge a second
  // line or reorder text, strip again (a bidi mark can hide a
  // suffix from the first pass), and bound the length. A
  // name that was only suffix text is unnamed, never the claim.
  const clean = (value: string): string => {
    const collapsed = value
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ").trim()
    if (collapsed.length <= DISPLAY_NAME_BOUND) return collapsed
    const cut = collapsed.slice(0, DISPLAY_NAME_BOUND)
    const last = cut.charCodeAt(cut.length - 1)
    return (last >= 0xd800 && last <= 0xdbff
      ? cut.slice(0, -1) : cut).trim()
  }
  // Also the bare suffix as the whole name (no leading space);
  // case-insensitive, mirroring stripCapabilitySuffix exactly.
  const strip = stripCapabilitySuffixMirror
  // Exact site label only: capability state is structured
  // (toolUseDecision/tested flags), never a name suffix, and the
  // internal ui2-/ui3- hash stays in the id field only.
  // H77-21: bound BEFORE stripping. The strip loop ran its
  // regexes over the raw website-controlled name first, so a
  // multi-megabyte name (or thousands of repeated suffixes)
  // blocked the event loop before the 200-char bound applied.
  // clean() collapses/trims first, so a real label after long
  // padding still survives; anything past the bound was never
  // displayable anyway.
  const base = strip(clean(strip(clean(entry.name)))
    .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim())
    .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim()
  return base
}

/** A row is displayable only with a real site label: missing names
 * and raw internal ui-/ui2-/ui3- hashes are never listed. */
/** Duplicate-identity signature: clean names no longer encode
 * capability state, so conflicting flags/tool claims must still
 * read as ambiguous, never first-wins. The tool_call evidence is
 * tri-state in the signature: an explicit false is a host verdict
 * that tools are off for this identity and must never read as the
 * same evidence as an absent tool_call (legacy shape, flags decide)
 * or a true twin, or contradictory duplicate rows would resolve by
 * row order and the explicit false could be silently overridden. */
function catalogSignature(entry: CatalogEntry, now: number, site: string): string {
  const flags = validatedFlags(entry, now)
  return JSON.stringify([displayName(entry, now, site), flags,
    entry.tool_call === true ? true
      : entry.tool_call === false ? false : null,
    hasLiveToolOptIn(entry, now),
    entry.identity?.site ?? null, entry.identity?.mode ?? null,
    entry.identity?.modality ?? null, entry.identity?.provider ?? null,
    entry.identity?.value ?? null, entry.identity?.kind ?? null,
    entry.identity?.accountId ?? null, entry.legacyId ?? null])
}

function usableDisplayName(entry: CatalogEntry): boolean {
  const name = displayName(entry, 0, "")
  return Boolean(name) && !/^ui[23]?-[0-9a-f]{32}$/i.test(name)
}

// A malformed catalogue row (null/scalar/array from a lower
// layer) is dropped, never a TypeError crash of the gate or
// listing: an unprovable row proves no identity and no claim.
function plainCatalogRow(candidate: unknown): candidate is CatalogEntry {
  return candidate !== null && typeof candidate === "object"
    && !Array.isArray(candidate)
}

/**
 * Route binding for one catalogue row. A row whose verified identity
 * names another site never belongs to this route. When the adapter
 * resolved an account (`expectedAccountId` a stable ID: an explicit
 * per-account route, or slot 1 on an unsuffixed route in registry
 * mode) only that account's ui3 rows bind — another
 * account's ui3 and the unscoped ui2 base are never a selection
 * there, mirroring the Magpie/OpenCode account projection. When it
 * resolved none (`null`, legacy single-connection mode) only
 * unscoped ui2/legacy rows bind. `undefined` is the direct-caller
 * legacy shape: site binding only, no account expectation.
 */
function rowBoundToRoute(
  entry: CatalogEntry, site: string,
  expectedAccountId: string | null | undefined,
): boolean {
  if (site && entry.identity?.site && entry.identity.site !== site)
    return false
  if (expectedAccountId === undefined) return true
  if (expectedAccountId === null)
    return !entry.id.startsWith("ui3-") && !entry.identity?.accountId
  return entry.id.startsWith("ui3-")
    && entry.identity?.accountId === expectedAccountId
    && entry.identity?.site === site
}
// The account expectation for a provider route: an explicit
// per-account route always binds to its own account (a contradicting
// adapter-resolved account fails closed); an unsuffixed route names
// slot 1 exactly and binds to the adapter-resolved slot-1 account
// when one is supplied. With none supplied (direct caller, no
// registry resolution) it binds no account at all — only unscoped
// ui2/legacy rows — never whichever account happens to be active.
function routeExpectation(
  provider: string, expectedAccountId: string | null | undefined,
): { site: MaxRouterSite; expected: string | null | undefined } {
  const route = providerRoute(provider)
  if (route.accountId) {
    if (expectedAccountId !== undefined && expectedAccountId !== route.accountId)
      throw new Error("BROWSER_ACCOUNT_MODEL_MISMATCH")
    return { site: route.site, expected: route.accountId }
  }
  return { site: route.site, expected: expectedAccountId ?? null }
}

/** Tool-schema gate decision for one exact catalogue identity. */
export interface ToolUseDecision {
  allowed: boolean
  /** Coded refusal when not allowed; null when allowed. */
  code: string | null
  /** Evidence basis when allowed; never a tier claim for opt-in. */
  basis: "l4" | "owner-opt-in" | null
  /** Resolved scoped identity the decision is bound to. */
  modelId: string
  /** Evidence expiry (epoch ms) bounding any positive cache. */
  expiresAt: number | null
  /** Exact gate stage that refused; absent when allowed. */
  innerStage?: string
  /** Exact owner next step for a refusal; absent when allowed.
   * Coded guidance only: no model label, URL or page text. */
  nextStep?: string
}

/**
 * DSH sends its active tool schemas on every agent turn and its model
 * contract carries no tool-capability field this adapter can gate on,
 * so the adapter gates here instead: schemas reach the website only
 * for an exact identity with validated unexpired L4+ proof or a live
 * owner tool opt-in (risk acceptance, labelled untested). A recorded
 * marker failure outranks an opt-in. Anything else — untested,
 * expired, forged, mismatched, ambiguous or unlisted — is refused
 * before any schema or website turn is sent. Plain chat without
 * schemas is not gated by this decision.
 */
export function toolUseDecision(
  catalog: readonly CatalogEntry[],
  model: string,
  now: number = Date.now(),
  site: string = "",
  expectedAccountId?: string | null,
): ToolUseDecision {
  // Every refusal names its exact gate stage and next step: a bare
  // code cannot tell the owner whether the catalogue disagreed with
  // itself, the model is unlisted, or evidence is simply missing.
  // All denials are pre-dispatch; no schemas or website turn are sent.
  const deny = (code: string, modelId = model,
    innerStage = "tool-gate", nextStep?: string): ToolUseDecision =>
    ({ allowed: false, code, basis: null, modelId, expiresAt: null,
      innerStage, ...(nextStep ? { nextStep } : {}) })
  const ambiguousDuplicates = (modelId = model): ToolUseDecision => deny(
    "BROWSER_CATALOGUE_AMBIGUOUS", modelId,
    "tool-gate-duplicate-catalogue-rows",
    "duplicate catalogue rows for this exact model disagree on tool "
    + "evidence (for example an explicit tool_call:false beside an "
    + "absent or true twin), so the gate fails closed in either row "
    + "order and no tool schemas were sent; refresh the model list, "
    + "and only send tool schemas once the catalogue carries one "
    + "consistent row for this identity, or explicitly select "
    + "another listed model")
  let rows = (Array.isArray(catalog) ? catalog : []).filter((candidate) =>
    plainCatalogRow(candidate) && candidate.id === model && usableDisplayName(candidate)
    && usableCatalogId(candidate.id)
    && rowBoundToRoute(candidate, site, expectedAccountId))
  if (!rows.length && LEGACY_MODEL_ID.test(model)
      && typeof expectedAccountId !== "string") {
    rows = (Array.isArray(catalog) ? catalog : []).filter((candidate) =>
      plainCatalogRow(candidate) && candidate.legacyId === model && usableDisplayName(candidate)
      && usableCatalogId(candidate.id)
      && rowBoundToRoute(candidate, site, expectedAccountId))
    if (rows.length > 1) return ambiguousDuplicates()
  }
  if (!rows.length) return deny("BROWSER_MODEL_UNAVAILABLE", model,
    "tool-gate-model-unavailable",
    "this exact model identity is not in the live catalogue, so no "
    + "tool schemas were sent; refresh the model list and explicitly "
    + "select a currently listed model")
  if (new Set(rows.map((row) => catalogSignature(row, now, site || row.identity?.site || ""))).size > 1)
    return ambiguousDuplicates(rows[0].id)
  const entry = rows[0]
  const flags = validatedFlags(entry, now)
  if (flags.failed) return deny("BROWSER_TOOL_TEST_FAILED", entry.id,
    "tool-gate-recorded-tool-test-failure",
    "this exact identity has a recorded tool-marker failure, so no "
    + "tool schemas were sent; re-run the model test for this exact "
    + "identity until it passes, or explicitly select another model")
  // Explicit tool_call:false outranks flag/opt-in claims on the
  // same row; contradictory evidence never opens the schema gate.
  if (entry.tool_call === false)
    return deny("BROWSER_TOOL_OPT_IN_REQUIRED", entry.id,
      "tool-gate-explicit-tool-call-false",
      "the catalogue carries an explicit tool_call:false verdict for "
      + "this exact identity, which outranks flag and opt-in claims "
      + "on the same row, so no tool schemas were sent; refresh the "
      + "model list after the catalogue verdict changes, or "
      + "explicitly select another listed model")
  // H57-2: an Arena label at the 200-char display bound may hide a
  // truncated Router/Auto tail, so it cannot prove the named
  // identity a tool claim requires — L4 flags and owner opt-in do
  // not override the unprovable label. Name the exact stage so the
  // owner does not chase missing evidence that is not the problem.
  if ((site === "arena" || entry.identity?.site === "arena")
      && [entry.name ?? "", entry.identity?.value ?? ""]
        .some((label) => arenaLabelAtDisplayBound(label)))
    return deny("BROWSER_TOOL_OPT_IN_REQUIRED", entry.id,
      "tool-gate-arena-label-truncation",
      "this Arena model label sits at the 200-character display "
      + "bound, so a trailing Router or Auto label could have been "
      + "truncated away and the named identity a tool claim "
      + "requires cannot be proven from it; no tool schemas were "
      + "sent and neither L4 proof nor an owner opt-in overrides "
      + "the unprovable label; explicitly select a named Arena "
      + "model whose exact label is below the display bound, or "
      + "use plain chat with this model")
  // Arena tool claims are capped to named Chat+Text/Code identities:
  // an ineligible identity never opens the schema gate on L4/opt-in.
  // Route site wins over a row's self-declared identity site: an
  // Arena-route row with missing/foreign identity is ineligible.
  const eligible = toolClaimEligible(entry, site || entry.identity?.site || "")
    && (!site || !entry.identity?.site || entry.identity.site === site)
  if (eligible && flags.level >= 4)
    return { allowed: true, code: null, basis: "l4",
      modelId: entry.id, expiresAt: flags.expiresAt }
  if (eligible && hasLiveToolOptIn(entry, now))
    return { allowed: true, code: null, basis: "owner-opt-in",
      modelId: entry.id, expiresAt: entry.toolOptIn?.expiresAt ?? null }
  return deny("BROWSER_TOOL_OPT_IN_REQUIRED", entry.id,
    "tool-gate-no-tool-evidence",
    "this exact identity has no validated tool proof and no live "
    + "owner tool opt-in, so no tool schemas were sent; record an "
    + "owner tool opt-in for this exact identity or explicitly "
    + "select a tool-proven model, then send a new message")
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
  expectedAccountId?: string | null,
): LlmResolvedModelInfo {
  const { site, expected } = routeExpectation(provider, expectedAccountId)
  const exactRows = (Array.isArray(catalog) ? catalog : []).filter((candidate) =>
    plainCatalogRow(candidate) && candidate.id === model && usableDisplayName(candidate)
    && usableCatalogId(candidate.id)
    && rowBoundToRoute(candidate, site, expected))
  // Conflicting duplicates for one identity are ambiguous, never a
  // first-wins race a forged L4 row could win.
  if (new Set(exactRows.map((row) => catalogSignature(row, now, site))).size > 1)
    throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
  const exact = exactRows[0]
  if (exact)
    return { provider, id: exact.id, name: displayName(exact, now, site), inputModalities: ["text"] as const }
  if (LEGACY_MODEL_ID.test(model) && typeof expected !== "string") {
    const migrated = (Array.isArray(catalog) ? catalog : []).filter((candidate) =>
      plainCatalogRow(candidate) && candidate.legacyId === model && usableDisplayName(candidate)
      && usableCatalogId(candidate.id)
      && rowBoundToRoute(candidate, site, expected))
    if (migrated.length > 1) throw new Error("BROWSER_CATALOGUE_AMBIGUOUS")
    if (migrated.length === 1)
      return { provider, id: migrated[0].id, name: displayName(migrated[0], now, site), inputModalities: ["text"] as const }
  }
  throw new Error("BROWSER_MODEL_UNAVAILABLE")
}

/**
 * Gate shared by model listing and exact resolution: only a connected site
 * with a complete reviewed chat map may reach catalogue discovery. Returns
 * the fail-closed diagnostic code, or null when discovery may proceed.
 */
const FAIL_CLOSED_SITES = new Set(["g4f", "askai", "t3-chat", "infinall"])

export function modelGateError(
  status: { mappingReady: boolean; connectionConfigured: boolean;
    candidateDriver?: string | null; siteId?: string;
    existingBrowser?: boolean } | undefined,
): string | null {
  // Fail-closed by design in existing-browser mode: exact unsupported
  // code, never masked as a generic missing map or login state.
  if (status?.existingBrowser && status.siteId
    && FAIL_CLOSED_SITES.has(status.siteId) && !status.mappingReady)
    return "EXISTING_BROWSER_SITE_UNSUPPORTED"
  // Candidate structural driver (Arena): discovery may be attempted;
  // the runtime validates every locator on the signed-in page and
  // fails closed with zero dispatch otherwise.
  if (!status?.mappingReady && !status?.candidateDriver)
    return "BROWSER_MAPPING_REQUIRED"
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
  expectedAccountId?: string | null,
): LlmModelInfo[] {
  const infos = modelInfosFromCatalog(provider, catalog, now, expectedAccountId)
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
  expectedAccountId?: string | null,
): LlmModelInfo[] {
  const { site, expected } = routeExpectation(provider, expectedAccountId)
  const byId = new Map<string, LlmModelInfo>()
  const signatures = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    if (!plainCatalogRow(entry)) continue
    if (!entry.id?.trim() || !usableDisplayName(entry)) continue
    if (!usableCatalogId(entry.id) || ambiguous.has(entry.id)) continue
    if (!rowBoundToRoute(entry, site, expected)) continue
    const info: LlmModelInfo = { provider, id: entry.id,
      name: displayName(entry, now, site), inputModalities: ["text"] as const }
    const existing = byId.get(entry.id)
    const signature = catalogSignature(entry, now, site)
    if (existing && signatures.get(entry.id) !== signature) {
      byId.delete(entry.id)
      ambiguous.add(entry.id)
      continue
    }
    if (!existing) { byId.set(entry.id, info); signatures.set(entry.id, signature) }
  }
  return [...byId.values()]
}

/**
 * A result-validation failure after the website turn was dispatched.
 * The result exists only because the turn landed, so every such
 * failure is stamped dispatched (never false, never absent) with
 * its exact validation stage and a do-not-resend next step: a bare
 * coded error here reads as "never sent" and invites a duplicate
 * resend of a turn the website already received and answered.
 */
export interface PostDispatchResultError extends Error {
  code: string
  dispatchState: "dispatched"
  dispatchAttempted: true
  innerStage: string
  nextStep: string
  /** Sanitized guard state, when the guard refusal is the cause. */
  guardDecision?: GuardDecisionSummary | null
  guardEscalations?: GuardEscalationNote[]
  /** Sanitized Arena routing record, when routing is the cause. */
  arenaRouting?: ArenaRoutingSummary
}

function postDispatchResultError(
  code: string, innerStage: string,
  stamps: Pick<PostDispatchResultError,
    "guardDecision" | "guardEscalations" | "arenaRouting"> = {},
): PostDispatchResultError {
  const nextStep = "inspect the website tab/thread to see the landed "
    + "turn and its reply; do not resend this turn - send a new "
    + "deliberate message in this Session to continue"
  const failure = new Error(
    `${code}: the website turn was already dispatched and its result `
    + `failed validation at ${innerStage}. Next step: ${nextStep}.`,
  ) as PostDispatchResultError
  failure.code = code
  failure.dispatchState = "dispatched"
  failure.dispatchAttempted = true
  failure.innerStage = innerStage
  failure.nextStep = nextStep
  // Exact coded cause stamps only (already sanitized by the
  // caller): the descriptor renders them so the Session sees why
  // this result was refused, not only that validation failed.
  if (stamps.guardDecision !== undefined)
    failure.guardDecision = stamps.guardDecision
  if (stamps.guardEscalations !== undefined)
    failure.guardEscalations = stamps.guardEscalations
  if (stamps.arenaRouting !== undefined)
    failure.arenaRouting = stamps.arenaRouting
  return failure
}

/**
 * Build the DSH-native chunk sequence for one completed website response.
 * A returned tool call is validated against the request's active schemas
 * before anything is emitted: unknown tools, malformed arguments and empty
 * text fail closed. No usage chunk is fabricated; the website reports none.
 * Every validation failure is post-dispatch (the result came from a
 * landed website turn) and carries the dispatched stamp above.
 *
 * H57-4: the guard/Arena/toolChoice verdicts are honoured for every
 * result shape, not only tool calls. A guard stop/repair, an Arena
 * no-dispatch record, or a forced toolChoice the result does not
 * satisfy refuses here instead of emitting the text/call anyway;
 * malformed guard/routing state fails closed the same way.
 */
export function resultChunks(
  result: BrowserBridgeResult,
  tools: GenerateOptions["tools"],
  toolChoice?: unknown,
): StreamChunk[] {
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw postDispatchResultError(
      "BROWSER_TOOL_CALL_INVALID", "result-validation-malformed-result")
  // Agent guard: allow/accept/warn (diagnostic) may emit; stop and
  // repair are refusals of this landed reply and must never reach
  // the Session as a finished step. A present-but-malformed guard
  // decision is unprovable state and fails closed identically.
  const rawGuard = (result as Record<string, unknown>).guardDecision
  if (rawGuard !== undefined && rawGuard !== null) {
    const guard = sanitizedGuardState(result)
    if (!guard?.guardDecision)
      throw postDispatchResultError(
        "BROWSER_AGENT_GUARD_INVALID_INPUT",
        "result-validation-guard-malformed")
    const decision = guard.guardDecision
    // A stop/repair refusal is refused whatever shape it judged,
    // with its exact guard code: the kind-mismatch check below
    // (0faa77c5) judges only emittable actions, and letting it
    // pre-empt a refusal collapsed e.g. marker-drift repair
    // beside a tool call to the generic invalid-input code.
    if (decision.action === "stop" || decision.action === "repair")
      throw postDispatchResultError(
        // Exact guard code when this face surfaces it; otherwise
        // the precise guard-refusal code, with the exact decision
        // still stamped below for the descriptor's guard summary.
        decision.code && SURFACED_CODES.has(decision.code)
          ? decision.code : "BROWSER_AGENT_GUARD_INVALID_INPUT",
        "result-validation-guard-refusal",
        { guardDecision: decision,
          guardEscalations: guard.guardEscalations })
    // The decision must judge the shape actually returned: a
    // text-kind allow beside a tool call (or a tool-call-kind
    // allow beside text only) leaves the emitted shape
    // unguarded, so it fails closed like a malformed decision.
    if ((decision.kind === "text" && result.toolCall)
        || ((decision.kind === "tool-call"
          || decision.kind === "tool-call-candidate")
          && !result.toolCall))
      throw postDispatchResultError(
        "BROWSER_AGENT_GUARD_INVALID_INPUT",
        "result-validation-guard-kind-mismatch",
        { guardDecision: decision,
          guardEscalations: guard.guardEscalations })
  }
  // Arena routing: a no-dispatch/fail-closed/fixture record beside
  // any result (text included) is a forged live claim: never emit
  // it. A present-but-malformed record is equally unprovable.
  const rawRouting = (result as Record<string, unknown>).arenaRouting
  if (rawRouting !== undefined && rawRouting !== null) {
    const routing = sanitizedArenaRouting(result)
    if (!routing)
      throw postDispatchResultError(
        "ARENA_SECTION_UNMAPPED", "result-validation-arena-routing")
    if (routing.dispatchAllowed !== true
        || routing.action === "fail-closed"
        || routing.sectionSwitch?.fixture === true
        || routing.sectionSwitch?.state === "refused")
      throw postDispatchResultError(
        routing.code || "ARENA_SECTION_UNMAPPED",
        "result-validation-arena-routing",
        { arenaRouting: routing })
  }
  // Forced toolChoice is a dispatch instruction the landed result
  // must satisfy exactly: "required"/a named function with no (or a
  // different) call, and "none" with a call, refuse instead of
  // silently emitting whatever the website returned.
  let forcedName: string | null = null
  let choiceKind: "auto" | "none" | "required" | "named" | null = null
  if (toolChoice !== undefined && toolChoice !== null) {
    if (toolChoice === "auto" || toolChoice === "none"
        || toolChoice === "required")
      choiceKind = toolChoice
    else if (toolChoice && typeof toolChoice === "object"
        && !Array.isArray(toolChoice)
        && (toolChoice as { type?: unknown }).type === "function") {
      const named = ((toolChoice as { function?: { name?: unknown } })
        .function?.name ?? (toolChoice as { name?: unknown }).name)
      if (typeof named === "string" && named) {
        choiceKind = "named"
        forcedName = named
      }
    }
    if (!choiceKind)
      throw postDispatchResultError(
        "BROWSER_TOOL_SCHEMA_INVALID",
        "result-validation-tool-choice-invalid")
  }
  const returnedName = result.toolCall
    && typeof result.toolCall === "object"
    && (result.toolCall as { function?: { name?: unknown } }).function
    && typeof (result.toolCall as { function: { name?: unknown } })
      .function.name === "string"
    ? (result.toolCall as { function: { name: string } }).function.name
    : null
  if (choiceKind === "none" && result.toolCall)
    throw postDispatchResultError(
      "BROWSER_TOOL_CALL_NOT_ALLOWED",
      "result-validation-tool-choice-none")
  if ((choiceKind === "required" || choiceKind === "named")
      && !result.toolCall)
    throw postDispatchResultError(
      "BROWSER_TOOL_CALL_REQUIRED",
      choiceKind === "named"
        ? "result-validation-tool-choice-forced-name"
        : "result-validation-tool-choice-required")
  if (choiceKind === "named" && returnedName !== forcedName)
    throw postDispatchResultError(
      "BROWSER_TOOL_CALL_NOT_ALLOWED",
      "result-validation-tool-choice-forced-name")
  if (result.toolCall) {
    const toolCall = result.toolCall as unknown as Record<string, unknown>
    const call = toolCall.function as Record<string, unknown> | null
    if (!call || typeof call !== "object" || Array.isArray(call)
      || toolCall.type !== "function"
      || typeof toolCall.id !== "string"
      || typeof call.name !== "string" || !call.name)
      throw postDispatchResultError(
        "BROWSER_TOOL_CALL_INVALID", "result-validation-malformed-result")
    const id = toolCall.id
    if (!Array.isArray(tools)
      || !tools.some((tool) => tool && typeof tool === "object"
        && tool.name === call.name))
      throw postDispatchResultError(
        "BROWSER_TOOL_CALL_NOT_ALLOWED",
        "result-validation-tool-not-allowed")
    if (typeof call.arguments !== "string")
      throw postDispatchResultError(
        "BROWSER_TOOL_CALL_INVALID",
        "result-validation-tool-call-invalid")
    let parsed: unknown
    try { parsed = JSON.parse(call.arguments) } catch {
      throw postDispatchResultError(
        "BROWSER_TOOL_CALL_INVALID",
        "result-validation-tool-call-invalid")
    }
    if (!id.trim() || !parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw postDispatchResultError(
        "BROWSER_TOOL_CALL_INVALID",
        "result-validation-tool-call-invalid")
    // The marker bridge mints this correlation id; brandString is the identity at runtime.
    const brandedId = id as ToolCallId
    const name = call.name as string
    const argumentsText = call.arguments as string
    return [
      { type: "block-start", index: 0, blockType: "tool-call" },
      { type: "tool-call-delta", index: 0, id: brandedId, name, argumentsDelta: argumentsText },
      { type: "block-end", index: 0, block: { type: "tool-call", id: brandedId, name, arguments: argumentsText } },
      { type: "finish", reason: { kind: "tool-calls" } },
    ]
  }
  if (typeof result.text !== "string" || !result.text.trim())
    throw postDispatchResultError(
      "EMPTY_RESPONSE", "result-validation-empty-response")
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
  "BROWSER_HOST_TURN_TIMEOUT", "BROWSER_QUEUE_TIMEOUT",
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
  "ONE_BROWSER_SWITCH_BLOCKED", "ONE_BROWSER_WINDOW_BUDGET",
  "ONE_BROWSER_WINDOW_CLOSE_FAILED",
  "BROWSER_TOOL_OPT_IN_INVALID", "BROWSER_TOOL_OPT_IN_REQUIRED",
  "BROWSER_TOOL_TEST_FAILED", "BROWSER_TOOL_RESULT_ACK_INVALID",
  "ACCOUNT_INVALID_REGISTRY", "ACCOUNT_REGISTRY_UNREADABLE",
  "ACCOUNT_REGISTRY_UNTRUSTED", "ACCOUNT_REGISTRY_BUSY",
  "ACCOUNT_REGISTRY_UNAVAILABLE",
  "BROWSER_TOOL_RESULT_CHUNK_DUPLICATE", "BROWSER_TOOL_RESULT_MISSING_PARTS",
  "BROWSER_TOOL_RESULT_REASSEMBLY_MISMATCH",
  "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
  "BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING", "INVALID_TURN_MODE",
  // Precise local-network, existing-browser, Terms, config-trust and
  // one-browser states reachable through the harness: collapsing
  // them hid the exact owner action (proxy/TLS/DNS, extension setup,
  // manual Terms choice) behind a generic failure.
  "BROWSER_NETWORK_PROXY_TUNNEL_FAILED",
  "BROWSER_NETWORK_PROXY_CONNECT_FAILED",
  "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
  "BROWSER_NETWORK_TLS_HANDSHAKE_FAILED",
  "BROWSER_NETWORK_DNS_FAILED",
  "BROWSER_NETWORK_CONNECTION_REFUSED",
  "BROWSER_NETWORK_CONNECTION_RESET",
  "BROWSER_NETWORK_CONNECTION_TIMEOUT",
  "BROWSER_NETWORK_UNREACHABLE", "BROWSER_NETWORK_PROTOCOL_FAILED",
  "EXISTING_BROWSER_NOT_SET_UP", "EXISTING_BROWSER_NOT_CONNECTED",
  "EXISTING_BROWSER_TIMEOUT", "EXISTING_BROWSER_SITE_INVALID",
  "EXISTING_BROWSER_SITE_UNSUPPORTED",
  "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED",
  "EXISTING_BROWSER_COOKIE_PASTE_NOT_USED",
  "EXISTING_BROWSER_GOOGLE_NOT_AUTOMATED",
  "EXISTING_BROWSER_COMMAND_INVALID",
  "EXISTING_BROWSER_RESPONSE_INVALID",
  "EXISTING_BROWSER_TAB_FAILED", "EXISTING_BROWSER_UNAUTHORIZED",
  "EXISTING_BROWSER_MESSAGE_TOO_LARGE", "EXISTING_BROWSER_FAILED",
  "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "BROWSER_ARENA_TERMS_REQUIRED",
  "ARENA_COMPLETION_UNPROVEN", "ARENA_GENERATING_UNPROVEN",
  "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE", "BROWSER_ARENA_DRIVER_INVALID",
  "BROWSER_ARENA_OBSERVATION_INVALID",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
  "BROWSER_ACCOUNT_PROFILE_NOT_FRESH", "BROWSER_CONNECTIONS_UNTRUSTED",
  "INVALID_BROWSER_ENV_PATH", "ONE_BROWSER_TAB_BUDGET",
  "BROWSER_RESPONSE_INVALID",
  "BROWSER_TAB_UNAVAILABLE", "BROWSER_TERMS_REQUIRED",
])

const RESUME = "send a new message in this Session to resume"
const FAILURE_GUIDANCE: Record<string, string> = {
  BROWSER_RUNTIME_CLOSED:
    "This MaxRouter adapter/runtime was disposed (the host plugin was unloaded, reloaded or restarted), so it refuses further list/resolve/chat calls and nothing was sent or substituted. Next step: restart or re-register the MaxRouter provider in DSH, then send a new message; a disposed adapter never resurrects its browser harness.",
  BROWSER_CAPTCHA_REQUIRED:
    `Solve the challenge yourself in the already-open browser window, then ${RESUME}; the paused turn was not resent.`,
  BROWSER_TURN_UNCERTAIN:
    "Inspect the website tab to see whether the turn landed, then send a new message in this Session; do not replay the uncertain turn.",
  BROWSER_LOGIN_REQUIRED:
    `The website session is missing or expired: reconnect the site manually with the same MAXROUTER_CONFIG_DIR, then ${RESUME} the same conversation.`,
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
    "This site has no reviewed chat map and is unsupported by design until a reviewed chat map/driver exists (for G4F Chat, AskAI.free, T3 Chat and Infinall the signed-in chat surface or reply extraction is not yet evidenced); zero models are listed, nothing was dispatched, and signing in, refreshing or switching browser mode alone will not enable it. Next step: collect the site evidence named in MaxRouter status/doctor, then add the reviewed map/driver in a reviewed change; until then choose a wired route (Duck.ai, Gemma AI, Arena or DeepSeek Chat) explicitly.",
  BROWSER_SESSION_ID_REQUIRED:
    "The application that creates the Agent must supply a stable, non-blank DSH SessionId (each subagent its own); no website turn was sent.",
  BROWSER_USER_TURN_REQUIRED:
    "The final user turn is empty, so it was refused before dispatch and the previous user turn was not resent; nothing was sent to the website. Send a non-empty user message in this Session to continue.",
  BROWSER_TOOL_OPT_IN_REQUIRED:
    "This exact model identity has no validated L4 tool-marker proof and no live owner tool opt-in, so no tool schemas were sent to the website and no website turn was spent. Explicitly accept untested tool use with a per-site toolOptIns entry naming this exact ui2-/ui3- model ID and acknowledged \"enable tools (untested)\" (bounded issuedAt/expiresAt), refresh the model list (display names stay the exact site label; the opt-in is structured state), then send a new message in this Session. An L4 claim earned through MCP persists in the shared claim file, but a single-auth (guest-only or signed-in-only) claim surfaces only on exact-auth MCP listing/status; this auth-blind face can use L4 proof only when both auth states hold it for this exact identity. Plain chat without tools remains available.",
  BROWSER_TOOL_TEST_FAILED:
    "This exact model identity has a recorded L4 tool-marker failure, so no tool schemas were sent and no website turn was spent. An owner tool opt-in does not override a recorded failure: re-run the model test for this exact identity (exact auth/mode/modality/provider) until L4 passes, or explicitly select another authorized model, then send a new message in this Session. Plain chat without tools remains available.",
  BROWSER_ACCOUNT_NOT_FOUND:
    "That route names no account in the local registry (a per-account route with an unknown account ID, or an unsuffixed slot-1 route while slot 1 is missing); check maxrouter_sites/status (never a label or email), re-add/connect slot 1 or fix the DSH provider route, restart DSH, then send a new message. The active account was not substituted.",
  BROWSER_ACCOUNT_DISABLED:
    "That account is disabled (for an unsuffixed route, slot 1); enable it explicitly or select another account route. Its models stay hidden and the active account was not substituted.",
  ACCOUNT_INVALID_REGISTRY:
    "The local account registry is corrupt and was not trusted or overwritten; restore or repair it outside DSH, then restart DSH. No account was guessed.",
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
  BROWSER_NETWORK_PROXY_TUNNEL_FAILED:
    "The browser could not open a proxy tunnel to the website. Check your system proxy/VPN settings; no automatic retry, proxy rotation or bypass was attempted. Run maxrouter doctor, fix the local network, then send a new message in this Session.",
  BROWSER_NETWORK_PROXY_CONNECT_FAILED:
    "The browser could not connect to the configured system proxy. Check your system proxy/VPN settings; no automatic retry or bypass was attempted. Run maxrouter doctor, fix the local network, then send a new message in this Session.",
  BROWSER_NETWORK_TLS_CERTIFICATE_FAILED:
    "The website TLS certificate could not be verified. Check the system clock and certificate/proxy settings; certificate errors are never ignored. Then send a new message in this Session.",
  BROWSER_NETWORK_TLS_HANDSHAKE_FAILED:
    "The TLS handshake with the website failed. Check the local network/proxy; no automatic retry was attempted. Then send a new message in this Session.",
  BROWSER_NETWORK_DNS_FAILED:
    "DNS lookup for the website failed. Check the local network/DNS settings; no automatic retry was attempted. Then send a new message in this Session.",
  EXISTING_BROWSER_NOT_SET_UP:
    "Existing-browser mode is not set up yet. Install the MaxRouter extension in your already-open Chrome/Edge and run the existing-browser setup, then send a new message in this Session. No cookie paste is used in this mode.",
  EXISTING_BROWSER_NOT_CONNECTED:
    "The MaxRouter extension in your already-open Chrome/Edge is not connected. Open Chrome/Edge with the extension enabled, then send a new message in this Session.",
  EXISTING_BROWSER_SITE_UNSUPPORTED:
    "Existing-browser discovery and chat are wired only for Duck.ai, Gemma AI, Arena and DeepSeek Chat. This site is unsupported by design: Connect opens its tab and runs the manual sign-in watch only, discovery/chat fail closed with zero models and zero dispatch, and signing in or switching to the isolated browser alone will not enable it (no reviewed map/driver exists there either). Next step: collect the site evidence named in MaxRouter status/doctor, then wire a reviewed existing-browser driver; until then use a wired site.",
  EXISTING_BROWSER_ACCOUNT_UNSUPPORTED:
    "Existing-browser mode uses your already-open browser tab and its own session, so per-account entries do not apply. Remove existingBrowser for this site to use isolated account profiles.",
  ARENA_TERMS_HUMAN_CHOICE_REQUIRED:
    "Arena is showing its Terms dialog; make that choice yourself in the browser window, then send a new message in this Session. It is never accepted automatically and nothing was dispatched.",
  BROWSER_ARENA_TERMS_REQUIRED:
    "Arena is showing its Terms dialog; make that choice yourself in the browser window, then send a new message in this Session. It is never accepted automatically and nothing was dispatched.",
  BROWSER_TERMS_REQUIRED:
    "The website is showing its Terms dialog in your browser tab; make that choice yourself there, then send a new message in this Session. It is never accepted automatically and nothing was dispatched.",
  BROWSER_CONNECTIONS_UNTRUSTED:
    "The saved connection references were refused as untrusted (symlink, another owner, or world-writable) and no profile was selected from them. Fix the connections file/directory ownership and permissions, then send a new message in this Session.",
  INVALID_BROWSER_ENV_PATH:
    "A MaxRouter environment directory is not an absolute path, so nothing was read or honored. Set it to an absolute path locally, restart DSH, then send a new message in this Session.",
  ONE_BROWSER_TAB_BUDGET:
    "This site window already holds the maximum number of tabs, so no new tab was opened and nothing was closed. Finish or close a tab, then send a new message in this Session.",
}

const CHECKPOINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The sanitized lastDiscoveryError shape recorded by the harness. */
export interface DiscoveryErrorRecord {
  code: string
  site: string
  operation: "models"
  innerStage?: string
  at: number
  automaticRetry: false
}

const DISCOVERY_SITES = new Set(["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"])

/**
 * Validate a lastDiscoveryError record for display: exact shape, one
 * of the eight sites, a coded failure, automaticRetry false. Anything
 * malformed or forged is dropped whole — never partially echoed.
 */
function discoveryErrorSuffix(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ""
  const record = raw as Partial<DiscoveryErrorRecord>
  if (typeof record.code !== "string" || !/^[A-Z][A-Z0-9_]{2,63}$/.test(record.code)
      || typeof record.site !== "string" || !DISCOVERY_SITES.has(record.site)
      || record.operation !== "models"
      || typeof record.at !== "number" || !Number.isFinite(record.at)
      || record.at < 0 || record.at > 8_640_000_000_000_000
      || record.automaticRetry !== false)
    return ""
  const innerStage = typeof record.innerStage === "string"
    && /^[a-z][a-z0-9-]{0,63}$/.test(record.innerStage)
    ? `, innerStage: ${record.innerStage}` : ""
  const emptied = record.code === "BROWSER_MAPPING_REQUIRED"
    || record.code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
  return ` lastDiscoveryError: {code: ${record.code}, site: ${record.site}, operation: models${innerStage}, at: ${new Date(record.at).toISOString()}, automaticRetry: false}. ${emptied ? "The model inventory is empty (zero models advertised for this unsupported site)" : "The previously listed model inventory was not replaced"} and discovery was not retried automatically.`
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

const ARENA_ROUTING_ACTIONS = new Set(["stay", "switch", "fail-closed"])
const ARENA_ROUTING_SECTIONS = new Set(["text", "code", "side-by-side",
  "search", "auto", "agent", "maxrouter-label", "image", "video"])
const ARENA_ROUTING_CODES = new Set([
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED", "ARENA_MODEL_LOCKED",
  "ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "ARENA_COMPARISON_NO_NAMED_MODEL",
  "ARENA_ORCHESTRATOR_NO_NAMED_MODEL", "ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION",
  "ARENA_SWITCH_MID_TURN", "ARENA_SECTION_OUT_OF_SCOPE",
  "ARENA_LOGIN_REQUIRED", "ARENA_RATE_LIMITED", "ARENA_ACCESS_DENIED",
  "ARENA_ROUTING_HINT_CONFLICT", "INVALID_ARENA_ROUTING_HINT",
  "INVALID_ARENA_SECTION", "BROWSER_CAPTCHA_REQUIRED",
  "ARENA_LABEL_CATALOGUE_REQUIRED", "ARENA_LABEL_NOT_IN_SECTION",
  "ARENA_LABEL_SECTION_AMBIGUOUS", "ARENA_SECTION_NOT_AGENT_CANDIDATE",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN", "BROWSER_ARENA_SWITCH_UNCERTAIN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN", "BROWSER_ARENA_SWITCH_CONFLICT",
])

/** Mirror of sanitizedArenaRouting (provider.mjs): coded fields only;
 * a model label, free-text reason or scope hash never crosses, and
 * anything malformed drops the whole record. */
export function sanitizedArenaRouting(source: unknown): ArenaRoutingSummary | null {
  const raw = (source && typeof source === "object"
    ? (source as Record<string, unknown>).arenaRouting : null) as
    Record<string, unknown> | null
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (typeof raw.action !== "string" || !ARENA_ROUTING_ACTIONS.has(raw.action)) return null
  if (!(raw.code === null || raw.code === undefined
    || (typeof raw.code === "string" && ARENA_ROUTING_CODES.has(raw.code)))) return null
  if (!(raw.targetSection === null || raw.targetSection === undefined
    || (typeof raw.targetSection === "string"
      && ARENA_ROUTING_SECTIONS.has(raw.targetSection)))) return null
  if (typeof raw.dispatchAllowed !== "boolean") return null
  if (raw.substitution !== "none" && raw.substitution !== "announced-fallback") return null
  const announcement = typeof raw.announcement === "string"
    && raw.announcement.length <= 512
    && /^Arena section switch: [a-z-]+( -> [a-z-]+)?( between turns|.*)?\.$/
      .test(raw.announcement)
    ? raw.announcement : null
  if (raw.announcement !== null && raw.announcement !== undefined
    && !announcement) return null
  let sectionSwitch: ArenaRoutingSummary["sectionSwitch"]
  if (raw.sectionSwitch !== undefined && raw.sectionSwitch !== null) {
    const sw = raw.sectionSwitch as Record<string, unknown>
    const states = ["not-required", "switched", "already-there", "refused"]
    const sectionOrNull = (value: unknown): boolean =>
      value === null || value === undefined
      || (typeof value === "string" && ARENA_ROUTING_SECTIONS.has(value))
    if (!sw || typeof sw !== "object" || Array.isArray(sw)
      || typeof sw.state !== "string" || !states.includes(sw.state)
      || !sectionOrNull(sw.from) || !sectionOrNull(sw.to)
      || typeof sw.announced !== "boolean"
      || typeof sw.fixture !== "boolean"
      || (sw.state === "switched" && !announcement)
      || (sw.fixture && raw.dispatchAllowed)) return null
    sectionSwitch = { state: sw.state, from: (sw.from as string) ?? null,
      to: (sw.to as string) ?? null, announced: sw.announced, fixture: sw.fixture }
  }
  return {
    action: raw.action, code: (raw.code as string) ?? null,
    targetSection: (raw.targetSection as string) ?? null,
    dispatchAllowed: raw.dispatchAllowed,
    substitution: raw.substitution as string, announcement,
    ...(sectionSwitch ? { sectionSwitch } : {}),
  }
}

function arenaRoutingSuffix(error: unknown): string {
  const routing = sanitizedArenaRouting(error)
  if (!routing) return ""
  const sw = routing.sectionSwitch
  return ` Arena: action=${routing.action}`
    + (routing.code ? ` code=${routing.code}` : "")
    + ` targetSection=${routing.targetSection ?? "none"}`
    + ` dispatchAllowed=${routing.dispatchAllowed}`
    + ` substitution=${routing.substitution}`
    + (sw ? ` sectionSwitch=${sw.state} from=${sw.from ?? "none"} to=${sw.to ?? "none"} announced=${sw.announced} fixture=${sw.fixture}` : "")
    + (routing.announcement ? ` ${routing.announcement}` : "")
    + " No section or model was substituted."
}

export type DispatchState = "not-dispatched" | "dispatched" | "uncertain"

/**
 * Dispatch evidence on an error/result, mirroring the shared
 * dispatch-evidence reader (src/browser/dispatch-evidence.mjs)
 * the bug monitor and CLI/MCP faces merge with: every stamp
 * spelling, counted send tally (dispatchCount/sends/chatPosts),
 * repair tally and structural proof (busy/answer/completion/
 * stall stage or phase, dispatched/landed step outcome, stall
 * shape, post-send diagnosis, counted chat requests/failures/
 * answers, sawBusy/composerCleared, a completed or repairing
 * tool loop, a send-click inner stage) is read wherever it
 * rides — top level, retry/detail/error/counts bags, the
 * runtime bugContext/bug bags, a nested toolLoop/internalPhase/
 * repair bag, or the cause chain. H86-2: this face read only
 * the top level and one nested error, so structural evidence
 * in error.counts, toolLoop, bugContext, counts.error or a
 * repair tally beside a stale dispatchAttempted:false /
 * notDispatched stamp was laundered into "nothing was sent"
 * guidance — a duplicate-send invitation. Most severe evidence
 * wins; proven not-dispatched survives only with no harder or
 * contradictory evidence. Bounded (four nested levels, cause
 * chain four) and cycle-safe; a throwing getter is unprovable
 * state and reads uncertain, never not-dispatched. Zero,
 * forged (string/NaN) or absent counts prove nothing — a bare
 * zero beside no other stamp stays unknown.
 */
const STRUCTURAL_STAGES = new Set(["dispatch", "dispatch-evidence",
  "busy-seen", "busy-detached", "answer-landed", "wait-heartbeat",
  "completion", "stall-timeout", "follow-up-ready"])
const STRUCTURAL_PHASES = new Set(["dispatch", "generating",
  "completion", "tool-loop", "done", "followup-ready",
  "between-tool-turns", "awaiting-tool-result", "completed",
  "marker-repair", "guard-repair", "ack-repair"])
const STRUCTURAL_STEP_OUTCOMES = new Set(["dispatched", "landed",
  "complete", "completed", "repair-dispatched", "busy"])
const STRUCTURAL_DIAGNOSES = new Set(["stream-no-token",
  "fake-completion", "answer-partial", "heading-only",
  "site-http-refusal", "chat-request-failed", "marker-drift"])
const STRUCTURAL_COUNT_KEYS = ["chatRequests", "chatFailed",
  "chatRefusals", "answersObserved", "answerCount", "ans",
  "ansTextLen", "busyCount", "heading", "stopCount",
  "generatingMarkers", "answerActions"]
const REPAIR_STAGES = new Set(["guard-repair", "marker-repair",
  "ack-repair"])
const REPAIR_TALLY_KEYS = ["guardRepairs", "markerRepairs",
  "ackRepairs", "repairCount"]
const TOOL_LOOP_DONE_OUTCOMES = new Set(["complete", "completed",
  "landed", "dispatched"])
const TOOL_LOOP_DONE_STAGES = new Set(["tool-result",
  "final-confirmation", "chunk-final", "chunk-completion"])
const UNCERTAIN_STATES = new Set(["unknown", "uncertain",
  "dispatched-uncertain", "dispatch-pending"])

interface DispatchEvidence {
  hard: boolean; uncertain: boolean; notDispatched: boolean;
  attempted: boolean; boundedNot: boolean; count: number | null;
}

function readDispatchEvidence(error: unknown): DispatchEvidence {
  const evidence: DispatchEvidence = { hard: false, uncertain: false,
    notDispatched: false, attempted: false, boundedNot: false,
    count: null }
  let detailUncertain = false
  const plain = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
  const get = (bag: Record<string, unknown>, key: string): unknown => {
    try { return bag[key] } catch {
      evidence.uncertain = true
      return undefined
    }
  }
  const seen = new Map<object, Set<string | null>>()
  const visit = (raw: unknown, depth: number,
      role: string | null = null, causeDepth = 0): void => {
    if (!plain(raw) && !(raw instanceof Error)) return
    const bag = raw as Record<string, unknown>
    const roles = seen.get(bag)
    // A bag already read is re-read only in the detail role,
    // where dispatched:null / state "unknown" is an explicit
    // uncertain stamp (mirrors the shared reader).
    if (roles && !(role === "detail" && !roles.has("detail"))) return
    if (roles) roles.add(role)
    else seen.set(bag, new Set([role]))
    if (get(bag, "dispatched") === true
        || get(bag, "notDispatched") === false)
      evidence.hard = true
    if (get(bag, "dispatchAttempted") === true)
      evidence.attempted = true
    // A retry bag's dispatched:null is the canonical unknown
    // placeholder, not an explicit uncertain stamp.
    if ((get(bag, "dispatched") === null && role !== "retry")
        || get(bag, "dispatchAttempted") === null
        || get(bag, "dispatchUncertain") === true
        || get(bag, "uncertainDispatch") === true
        || get(bag, "safety") === "unsafe"
        || get(bag, "retrySafety") === "unsafe")
      evidence.uncertain = true
    if (get(bag, "notDispatched") === true) {
      evidence.boundedNot = true
      evidence.notDispatched = true
    }
    if (get(bag, "dispatched") === false
        || get(bag, "dispatchAttempted") === false)
      evidence.notDispatched = true
    for (const key of ["dispatchState", "dispatchedState"]) {
      const state = get(bag, key)
      if (state === "dispatched") evidence.hard = true
      else if (typeof state === "string" && UNCERTAIN_STATES.has(state)) {
        if (role === "detail") detailUncertain = true
        else evidence.uncertain = true
      } else if (state === "not-dispatched")
        evidence.notDispatched = true
    }
    const countsRaw = get(bag, "counts")
    const counts = plain(countsRaw) ? countsRaw : null
    for (const key of ["dispatchCount", "sends", "chatPosts"]) {
      for (const value of [get(bag, key),
          counts ? get(counts, key) : null]) {
        if (Number.isInteger(value) && (value as number) > 0) {
          evidence.hard = true
          if (key === "dispatchCount"
              && (evidence.count === null
                || (value as number) > evidence.count))
            evidence.count = Math.min(value as number, 100_000)
        }
      }
    }
    // A counted repair in this turn's toolLoop/internalPhase/
    // bugContext/repair bag is a follow-up turn dispatched after
    // an answer landed: hard send evidence.
    if (role === "toolLoop" || role === "internalPhase"
        || role === "bugContext" || role === "repair") {
      for (const key of REPAIR_TALLY_KEYS) {
        if ((Number.isInteger(get(bag, key))
              && (get(bag, key) as number) > 0)
            || (counts && Number.isInteger(get(counts, key))
              && (get(counts, key) as number) > 0))
          evidence.hard = true
      }
    }
    if ((role === "toolLoop"
          && REPAIR_STAGES.has(get(bag, "stage") as string))
        || (role === "internalPhase"
          && REPAIR_STAGES.has(get(bag, "kind") as string)))
      evidence.hard = true
    const stage = get(bag, "stage") ?? get(bag, "step")
    if (STRUCTURAL_STAGES.has(stage as string)) evidence.hard = true
    const phase = get(bag, "phase")
    if (STRUCTURAL_PHASES.has(phase as string)) evidence.hard = true
    else if (phase === "dispatched-uncertain")
      evidence.uncertain = true
    const stepOutcome = get(bag, "stepOutcome")
    if (STRUCTURAL_STEP_OUTCOMES.has(stepOutcome as string))
      evidence.hard = true
    else if (stepOutcome === "uncertain") evidence.uncertain = true
    if (get(bag, "outcome") === "uncertain") evidence.uncertain = true
    const stallShape = get(bag, "stallShape")
    if (typeof stallShape === "string" && stallShape)
      evidence.hard = true
    if (STRUCTURAL_DIAGNOSES.has(get(bag, "diagnosis") as string))
      evidence.hard = true
    if (get(bag, "sawBusy") === true || get(bag, "busy") === true
        || get(bag, "composerCleared") === true)
      evidence.hard = true
    const observed = get(bag, "observed")
    if (plain(observed) && (get(observed, "assistant") === true
        || get(observed, "done") === true))
      evidence.hard = true
    const toolLoop = get(bag, "toolLoop")
    if (plain(toolLoop)
        && (TOOL_LOOP_DONE_OUTCOMES.has(get(toolLoop, "outcome") as string)
          || TOOL_LOOP_DONE_STAGES.has(get(toolLoop, "stage") as string)
          || REPAIR_STAGES.has(get(toolLoop, "stage") as string)))
      evidence.hard = true
    if (role === "toolLoop"
        && (TOOL_LOOP_DONE_OUTCOMES.has(get(bag, "outcome") as string)
          || TOOL_LOOP_DONE_STAGES.has(stage as string)))
      evidence.hard = true
    for (const key of ["innerStage", "errorStage"]) {
      const inner = get(bag, key)
      if (inner === "deepseek-dispatch-evidence"
          || inner === "generation-stall" || inner === "answer-count")
        evidence.hard = true
      if (inner === "send-click" || inner === "deepseek-send-click"
          || inner === "deepseek-send")
        evidence.uncertain = true
    }
    for (const countsBag of [bag, counts]) {
      if (!countsBag) continue
      for (const key of STRUCTURAL_COUNT_KEYS)
        if (Number.isInteger(get(countsBag, key))
            && (get(countsBag, key) as number) > 0)
          evidence.hard = true
      if (Number.isInteger(get(countsBag, "messageCount"))
          && (get(countsBag, "messageCount") as number) >= 2)
        evidence.hard = true
    }
    if (depth > 0) {
      visit(get(bag, "retry"), depth - 1, "retry", causeDepth)
      visit(get(bag, "detail"), depth - 1, "detail", causeDepth)
      visit(get(bag, "error"), depth - 1, null, causeDepth)
      visit(get(bag, "bugContext"), depth - 1, "bugContext", causeDepth)
      visit(get(bag, "bug"), depth - 1, "bug", causeDepth)
      visit(get(bag, "toolLoop"), depth - 1, "toolLoop", causeDepth)
      visit(countsRaw, depth - 1, "counts", causeDepth)
      visit(get(bag, "internalPhase"), depth - 1, "internalPhase",
        causeDepth)
      visit(get(bag, "repair"), depth - 1, "repair", causeDepth)
    }
    if (causeDepth < 4)
      visit(get(bag, "cause"), depth, "cause", causeDepth + 1)
  }
  visit(error, 4)
  if (detailUncertain && evidence.notDispatched)
    evidence.uncertain = true
  // notDispatched:true beside dispatchAttempted:true is a
  // contradictory pair: uncertain, never proven not-dispatched
  // and never proven dispatched on that stamp alone. Other
  // hard evidence still outranks the pair.
  if (evidence.boundedNot && evidence.attempted && !evidence.hard)
    evidence.uncertain = true
  return evidence
}

function countedDispatches(error: unknown): number | null {
  return readDispatchEvidence(error).count
}

/**
 * Truthful dispatch state from an error's stamps and structural
 * evidence, or null when nothing proves anything. Hard evidence
 * (counted/structural dispatch) wins over every softer stamp,
 * including a stale dispatchAttempted:false / notDispatched
 * beside it; an uncertain stamp likewise wins over a
 * not-dispatched one: hard uncertainty is never laundered into
 * "never sent", which would invite a resend of a turn the
 * website may already have received.
 */
export function dispatchStateOf(error: unknown): DispatchState | null {
  const evidence = readDispatchEvidence(error)
  if (evidence.hard) return "dispatched"
  if (evidence.attempted && !evidence.boundedNot) return "dispatched"
  if (evidence.uncertain) return "uncertain"
  if (evidence.notDispatched) return "not-dispatched"
  return null
}

/**
 * Codes that can arise after a chat turn is on the wire (or while
 * its landing is unproven), so an unstamped failure still carries
 * unknown dispatch truth: the descriptor must say uncertain /
 * do-not-resend instead of the code's plain send-a-new-message
 * guidance. Setup/discovery/preflight codes are absent by design:
 * unstamped, they dispatched nothing and keep exact guidance; a
 * dispatched/uncertain stamp on ANY code still overrides below.
 */
const UNKNOWN_DISPATCH_CODES = new Set([
  "BROWSER_TURN_UNCERTAIN", "BROWSER_CANCELLED",
  "BROWSER_OPERATION_FAILED", "BROWSER_UI_TIMEOUT",
  "BROWSER_RESPONSE_TIMEOUT", "BROWSER_HOST_TURN_TIMEOUT",
  "BROWSER_AMBIGUOUS_RESPONSE", "BROWSER_SITE_ERROR",
  "BROWSER_TAB_UNAVAILABLE", "BROWSER_SESSION_TAB_CLOSED",
  "EXISTING_BROWSER_TIMEOUT", "EXISTING_BROWSER_RESPONSE_INVALID",
  "EXISTING_BROWSER_FAILED", "EXISTING_BROWSER_TAB_FAILED",
  "ARENA_COMPLETION_UNPROVEN", "ARENA_GENERATING_UNPROVEN",
  "BROWSER_ARENA_SWITCH_UNCERTAIN", "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
  // H54-7 (H51-4 residual): every other surfaced code that can arise
  // at/after dispatch, mirroring the bug monitor's post-dispatch
  // classes (site-error, response-invalid, bridge, rate-limit,
  // timeout, network/navigation, site-refused/access-denied, guard,
  // tool, identity, runtime, conversation-state). Unstamped, none of
  // these proves nothing was sent, so none may carry plain
  // send-a-new-message / nothing-was-sent guidance. Proven
  // pre-dispatch families stay absent and precise: setup/config/
  // account/catalogue/discovery, queue/busy/capacity/sign-in waits,
  // checkpoint/compaction/preflight, tool opt-in/test gates, schema/request
  // refusals, send-disabled/chat-not-empty composer checks, human gates (captcha/login/Terms: manual resume, and
  // post-submit occurrences are stamped by their producers), and the
  // disposed-adapter refusal.
  // Site/refusal/quota surfaces that can answer a submitted turn.
  "EMPTY_RESPONSE", "INVALID_MODEL_IDENTITY",
  "BROWSER_SITE_UNAVAILABLE", "BROWSER_RATE_LIMITED",
  "ARENA_RATE_LIMITED", "BROWSER_ACCESS_DENIED", "ARENA_ACCESS_DENIED",
  // Navigation/layout/control failures around the send click and
  // while the reply streams.
  "BROWSER_NAVIGATION_TIMEOUT", "BROWSER_NAVIGATION_FAILED",
  "BROWSER_LAYOUT_CHANGED", "BROWSER_CONTROL_OBSTRUCTED",
  "BROWSER_COMPOSER_MISMATCH",
  // Conversation/thread state discovered at or after dispatch.
  "BROWSER_CONVERSATION_CONFLICT", "BROWSER_CONVERSATION_CLOSED",
  "BROWSER_INVALID_CONVERSATION",
  // Response/tool-result validation of a landed turn.
  "BROWSER_RESPONSE_INVALID", "BROWSER_RESPONSE_TOO_LARGE",
  "EXISTING_BROWSER_MESSAGE_TOO_LARGE",
  "BROWSER_TOOL_CALL_REQUIRED", "BROWSER_TOOL_CALL_INVALID",
  "BROWSER_TOOL_CALL_NOT_ALLOWED", "BROWSER_TOOL_CALL_MULTIPLE",
  "BROWSER_TOOL_CALL_TOO_LARGE", "BROWSER_TOOL_ARGUMENTS_INVALID",
  "BROWSER_TOOL_RESULT_INVALID", "BROWSER_TOOL_RESULT_TOO_LARGE",
  "BROWSER_TOOL_RESULT_CHUNK_INVALID",
  "BROWSER_TOOL_RESULT_SPILL_INVALID",
  "BROWSER_TOOL_RESULT_CHUNK_DUPLICATE",
  "BROWSER_TOOL_RESULT_MISSING_PARTS",
  "BROWSER_TOOL_RESULT_REASSEMBLY_MISMATCH",
  "BROWSER_TOOL_RESULT_SPILL_REQUIRED",
  "BROWSER_TOOL_RESULT_TOO_LARGE_FOR_CHUNKING",
  "BROWSER_TOOL_RESULT_ACK_INVALID",
  // Agent-guard stops judged on the website's reply.
  "BROWSER_AGENT_LOOP_GUIDANCE", "BROWSER_AGENT_LOOP_DETECTED",
  "BROWSER_AGENT_STEP_BUDGET_EXHAUSTED",
  "BROWSER_TOOL_PROSE_ACTION_CLAIM", "BROWSER_TOOL_MARKER_DRIFT",
  "BROWSER_AGENT_GUARD_INVALID_INPUT",
  // Arena section/identity state judged around a dispatched turn.
  "ARENA_SECTION_UNMAPPED", "ARENA_SECTION_LOCKED",
  "ARENA_MODEL_LOCKED", "ARENA_SWITCH_MID_TURN",
  "BROWSER_ARENA_SECTION_UNMAPPED", "BROWSER_ARENA_WRONG_SECTION",
  "BROWSER_ARENA_SECTION_DRIFT", "BROWSER_ARENA_SECTION_AMBIGUOUS",
  "BROWSER_ARENA_SECTION_LOCKED", "BROWSER_ARENA_IDENTITY_DRIFT",
  "BROWSER_ARENA_IDENTITY_UNPROVEN",
  "BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS",
  "BROWSER_ARENA_SWITCH_CONFLICT",
  "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE",
  "BROWSER_ARENA_DRIVER_INVALID", "BROWSER_ARENA_OBSERVATION_INVALID",
  "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED",
])
const unknownDispatchCode = (code: string): boolean =>
  UNKNOWN_DISPATCH_CODES.has(code) || code.startsWith("BROWSER_NETWORK_")

function dispatchSuffix(error: unknown, code: string): string {
  const state = dispatchStateOf(error)
  if (state === "dispatched") {
    const counted = countedDispatches(error)
    return " Dispatch state: dispatched (dispatchAttempted: true"
      + `${counted !== null ? `, dispatchCount: ${counted}` : ""}).`
      + " Next step: inspect the website tab; do not resend this turn."
  }
  if (state === "uncertain")
    return " Dispatch state: uncertain (dispatchAttempted: null). Next step: inspect the website tab to see whether the turn landed; do not resend this turn."
  if (state === "not-dispatched")
    return " Dispatch state: not-dispatched (dispatchAttempted: false); nothing was sent to the website."
  // No stamp: unknown stays unknown. For the codes that can arise
  // around/after a chat dispatch, say so instead of letting a bare
  // failure read as "never sent".
  if (unknownDispatchCode(code))
    return " Dispatch state: uncertain (dispatchAttempted: null). Next step: inspect the website tab to see whether the turn landed; do not resend this turn."
  return ""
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
  const rawStage = (error as { innerStage?: unknown } | null)?.innerStage
  // A result-validation failure stamped dispatched/uncertain: the
  // turn already landed and only its result was refused, so the
  // guidance must name that and forbid a resend, never the generic
  // "inspect status, then send a new message" resume wording.
  const dispatchState = dispatchStateOf(error)
  // H51-4: a dispatched/uncertain stamp (or an unstamped code that
  // can only be judged after dispatch was possible) must never ride
  // beside the code's plain guidance claiming nothing was sent or
  // inviting a new message as the next step: that laundered the
  // dispatch truth and invited a duplicate resend. The exact code
  // and inner stage stay; the one safe next step replaces it.
  // Stall-paused (resumable checkpoint), host-abort-after-completion
  // and result-validation keep their precise do-not-resend/resume
  // guidance below.
  const dispatchRisk = dispatchState === "dispatched"
    || dispatchState === "uncertain"
    || (dispatchState === null && unknownDispatchCode(code))
  const postDispatchResult = typeof rawStage === "string"
    && rawStage.startsWith("result-validation-")
    && dispatchState !== "not-dispatched"
  const guidance = postDispatchResult
    ? "The website turn was already dispatched and its result failed validation, so nothing was emitted for this step and no tool was executed on it. Inspect the website tab/thread to see the landed turn and its reply; do not resend this turn - send a new deliberate message in this Session to continue."
    : rawStage === "host-abort-after-completion"
    ? "The host aborted after the website turn completed; the landed answer was recorded host-side and no chunks were emitted for the cancelled step. Do not resend this turn; send a new message in this Session to continue."
    : code === "BROWSER_STALL_PAUSED_RESUMABLE"
    ? challengeWaiting
      ? `Solve the website check yourself in the already-open browser window, then ${RESUME}; the task is paused at a durable checkpoint and resumes exactly where it stopped. Nothing was resent, substituted or discarded.`
      : `Complete the required website step yourself in the already-open browser window, then ${RESUME}; the task is paused at a durable checkpoint and resumes exactly where it stopped. Nothing was resent, substituted or discarded.`
    : dispatchRisk
    ? dispatchState === "dispatched"
      ? "This failure happened after the website turn was dispatched, so the turn may already be in the website conversation and must not be resent. Inspect the website tab/thread first; only after the tab proves what landed, address the failure above and send a new deliberate message in this Session to continue."
      : "The dispatch state of this turn is unknown, so it may already have reached the website and must not be resent; do not replay the uncertain turn. Inspect the website tab/thread first; only after the tab proves no turn landed, address the failure above and send a new deliberate message in this Session."
    // Exact tool-gate stages whose refusal an opt-in cannot cure
    // must not ride beside the generic BROWSER_TOOL_OPT_IN_REQUIRED
    // guidance telling the owner to record one (H60-16): the exact
    // stage guidance below and the stamped next step are the truth.
    : rawStage === "tool-gate-arena-label-truncation"
    ? "This Arena model label sits at the 200-character display bound, so a trailing Router or Auto label could have been truncated away and the named identity a tool claim requires cannot be proven from it; no tool schemas were sent and neither L4 proof nor an owner opt-in overrides the unprovable label."
    : rawStage === "tool-gate-explicit-tool-call-false"
    ? "The catalogue carries an explicit tool_call:false verdict for this exact identity, which outranks flag and opt-in claims on the same row, so no tool schemas were sent."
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
  const rawInnerStage = (error as { innerStage?: unknown } | null)?.innerStage
  // Any closed-shape stage stamp crosses (not only the unsupported-
  // site stages): the exact where is what lets the owner act, and a
  // lowercase hyphenated token carries no page text, URL or secret.
  const innerStage = typeof rawInnerStage === "string"
    && /^[a-z][a-z0-9-]{0,63}$/.test(rawInnerStage)
    ? ` Inner stage: ${rawInnerStage}.`
    : dispatchRisk
      ? ` Inner stage: ${dispatchState === "dispatched"
        ? "chat-dispatch-proven" : "chat-dispatch-unknown"}.`
      : ""
  const suffix = dispatchSuffix(error, code)
  // A stamped next step crosses only in closed coded-guidance shape
  // (bounded plain text, no URL), and only when the dispatch suffix
  // does not already carry the next step: a forged stamp must never
  // smuggle a link or page text into the Session. The bound covers
  // the longest exact coded guidance this adapter itself stamps
  // (the 417-char Arena label-truncation next step, H60-16): a
  // tighter bound silently dropped that exact guidance and left
  // the generic per-code text, which for that stage advises the
  // one action (record an opt-in) that cannot cure the refusal.
  const rawNextStep = (error as { nextStep?: unknown } | null)?.nextStep
  const nextStep = typeof rawNextStep === "string"
    && rawNextStep.length <= 512
    && /^[A-Za-z0-9][A-Za-z0-9 ,.;:'()\/_-]*$/.test(rawNextStep)
    && !/https?\b|:\/\//i.test(rawNextStep)
    && !suffix.includes("Next step:")
    && !(dispatchRisk && code !== "BROWSER_STALL_PAUSED_RESUMABLE"
      && /resend|send (?:a new|again)|try again/i.test(rawNextStep)
      && !/do not resend/i.test(rawNextStep))
    ? ` Next step: ${rawNextStep}.` : ""
  return {
    code: `MAXROUTER_${code}`,
    message: `MaxRouter browser provider failed (${code}). ${guidance}${innerStage}${suffix}${nextStep}${checkpoint}${guardSuffix(error)}${arenaRoutingSuffix(error)}${discoveryErrorSuffix(lastDiscoveryError)}`,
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

/**
 * A host abort that landed while a chat turn was in flight (or after
 * it completed) must never read as a plain cancellation: the turn
 * may already have been sent to — or answered by — the website, and
 * a host that treats the abort as "never sent" resends it. Unless
 * the underlying error proves not-dispatched, this is the precise
 * uncertain state with its inner stage and do-not-resend next step.
 * `completed` means the website turn finished and its answer was
 * recorded host-side before the abort was observed.
 */
export function abortedChatError(
  error?: unknown,
  completed = false,
): Error & { code: string; dispatchState: DispatchState;
  dispatchAttempted: boolean | null; innerStage: string;
  nextStep: string } {
  const proven = dispatchStateOf(error)
  const state: DispatchState = completed
    ? (proven === "not-dispatched" ? "not-dispatched" : "dispatched")
    : proven === "not-dispatched" ? "not-dispatched"
    : proven === "dispatched" ? "dispatched" : "uncertain"
  const innerStage = completed
    ? "host-abort-after-completion"
    : state === "dispatched" ? "host-abort-after-dispatch"
    : state === "uncertain" ? "host-abort-dispatch-unknown"
    : "host-abort-before-dispatch"
  const nextStep = completed
    ? "the website turn already completed and its answer was recorded; do not resend this turn — send a new message in this Session to continue"
    : state === "not-dispatched"
      ? "nothing was sent to the website; send a new deliberate message when ready"
      : "inspect the website tab to see whether the turn landed; do not resend this turn"
  const failure = new Error(
    `BROWSER_TURN_UNCERTAIN: the host aborted ${completed
      ? "after the website turn completed"
      : "while the chat turn was in flight"}; dispatch state is ${state}. Next step: ${nextStep}.`,
  ) as Error & { code: string; dispatchState: DispatchState;
    dispatchAttempted: boolean | null; innerStage: string;
    nextStep: string }
  failure.code = "BROWSER_TURN_UNCERTAIN"
  failure.dispatchState = state
  failure.dispatchAttempted = state === "dispatched" ? true
    : state === "not-dispatched" ? false : null
  failure.innerStage = innerStage
  failure.nextStep = nextStep
  failure.stack = undefined
  return failure
}

/**
 * Await `work`, but stop waiting promptly when `signal` aborts. The
 * underlying work is NOT cancelled (catalogue discovery is coalesced
 * across callers and sends no chat; one caller aborting must not kill
 * another caller's discovery) — only this caller's wait ends, with the
 * sanitized abort stub. The abort listener is always removed when the
 * wait settles either way: a long-lived host signal reused across many
 * turns must not accumulate one listener per resolve/gate call.
 */
export async function awaitWithAbort<T>(
  work: Promise<T>, signal?: AbortSignal,
): Promise<T> {
  if (!signal) return work
  if (signal.aborted) throw sanitizedAbortReason()
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(sanitizedAbortReason())
        signal.addEventListener("abort", onAbort, { once: true })
      }),
    ])
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort)
  }
}
