// Local agent adapter over the same browser runtime. No second transport.
//
// Capability honesty contract: website models have no native tool
// calling and no native streaming here. Host tools run through the
// sequential text-marker bridge (one call per turn, host executes),
// and a model is only ever "tested" at the tier proven for its exact
// model-tests identity key (site/mode/modality/provider/model/auth).
// Discovery alone proves no tier: without an exact identity, tested
// flags are the all-false baseline.
import { join } from "node:path"
import { configDir, legacyConfigDir, optionsForSite } from "./config.mjs"
import { persistConnections } from "./connection-store.mjs"
import { validProfileId } from "./profiles.mjs"
import { readBoundedLocalText } from "./local-text.mjs"
import { BrowserRuntime } from "./runtime.mjs"
import { SITES, siteById, selectorMap, mappingReport } from "./sites.mjs"
import { modelReadiness } from "../doctor.mjs"
import { digest, validConversationKey } from "./conversations.mjs"
import { CheckpointStore, CHECKPOINT_PHASES } from "./checkpoint.mjs"
import { testedFlagsOf, sanitizedArenaRouting } from "./provider.mjs"
import {
  MODEL_TEST_TIERS, normalizeClaimKey, createClaim, createClaimStore,
  canRunTier, claimSummary, modelTestCapabilityFlags,
  runModelTestTier, runModelTestProtocol, activeToolOptIn
} from "./model-tests.mjs"

export { MODEL_TEST_TIERS }
export const MAX_HARNESS_CALLS = 32
/** The one tool bridge this harness offers. Never native, never parallel. */
export const TOOL_BRIDGE = Object.freeze({
  type: "text-marker-sequential", kind: "text-marker", mode: "sequential",
  native: false, parallel: false, maxCallsPerTurn: 1, hostExecutes: true
})
const UNTESTED = Object.freeze(modelTestCapabilityFlags(
  createClaim({ site: "gemma", model: "untested", auth: "guest" }, { now: 0 }), { now: 0 }))
function capabilities(tested = UNTESTED) {
  return {
    textOnly: true, nativeTools: false, nativeStreaming: false,
    toolBridge: { ...TOOL_BRIDGE }, tested: { ...tested }
  }
}
const plainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const CODE_RE = /^[A-Z][A-Z0-9_]{2,63}$/
const CHECKPOINT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const TERMINAL_PHASES = new Set(["completed", "switched"])
const STALL_KINDS = new Set(["challenge", "login-expired", "login-required",
  "session-tab-closed", "host-timeout", "site-error", "unknown"])
const STALL_AT_PHASES = new Set(["before-send", "during-generation",
  "after-dispatch-uncertain", "between-turns"])
const DISPATCH_STATES = new Set(["not-dispatched", "dispatched", "uncertain"])
// Probe methods each tier needs (model-tests.mjs probe interface).
const TIER_PROBE_METHODS = [
  ["listModels"], ["selectModel"], ["sendTurn"], ["sendTurn"],
  ["sendTurn", "sendToolResult"], ["runCodingLoop"]
]

/** Sanitized machine code for an error; raw text never surfaces. */
function errorCode(error) {
  if (error?.challengeWaiting) return "BROWSER_CAPTCHA_REQUIRED"
  if (error?.hostAborted || error?.name === "AbortError") return "BROWSER_CANCELLED"
  if (error?.name === "TimeoutError") return "BROWSER_UI_TIMEOUT"
  for (const candidate of [error?.checkpointCode, error?.code,
    String(error?.message || "").split(":", 1)[0].trim()])
    if (typeof candidate === "string" && CODE_RE.test(candidate)) return candidate
  return "BROWSER_OPERATION_FAILED"
}
/**
 * The lastDiscoveryError shape, everywhere it surfaces:
 * { code, site, operation: "models", at, automaticRetry: false }.
 * Codes and timestamps only; no URLs, prompts, selectors or detail.
 */
function discoveryErrorShape(raw, site, now) {
  if (!plainObject(raw)) return null
  const code = typeof raw.code === "string" && CODE_RE.test(raw.code)
    ? raw.code : null
  if (!code) return null
  return {
    code, site, operation: "models",
    at: Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : now,
    automaticRetry: false
  }
}
function finiteOrNull(value) { return Number.isFinite(value) ? value : null }
function tokenOrNull(value, max = 256) {
  return typeof value === "string" && value.length >= 1 && value.length <= max
    && !/[\s\u0000-\u001f\u007f]/.test(value) && !value.includes("://")
    ? value : null
}
/** Checkpoint status summary: identity hashes and plan/workspace
 *  hashes never leave the harness; only resume-relevant state does. */
function checkpointSummary(source, site, now) {
  if (!plainObject(source)) return null
  const checkpointId = typeof source.checkpointId === "string"
    && CHECKPOINT_ID_RE.test(source.checkpointId) ? source.checkpointId : null
  const phase = CHECKPOINT_PHASES.includes(source.phase) ? source.phase : null
  const expiresAt = finiteOrNull(source.expiresAt)
  const expired = source.expired === true
    || (expiresAt !== null && expiresAt <= now)
  const stall = plainObject(source.stall)
    && STALL_KINDS.has(source.stall.kind)
    && STALL_AT_PHASES.has(source.stall.atPhase)
    && DISPATCH_STATES.has(source.stall.dispatchState)
    ? {
        kind: source.stall.kind, atPhase: source.stall.atPhase,
        dispatchState: source.stall.dispatchState,
        since: finiteOrNull(source.stall.since),
        deadline: finiteOrNull(source.stall.deadline)
      }
    : null
  return {
    checkpointId, site,
    modelId: tokenOrNull(source.modelId, 128),
    phase,
    sequence: Number.isInteger(source.sequence) && source.sequence >= 0
      ? source.sequence : null,
    resumable: checkpointId !== null && phase !== null && !expired
      && !TERMINAL_PHASES.has(phase),
    expired,
    createdAt: finiteOrNull(source.createdAt),
    updatedAt: finiteOrNull(source.updatedAt),
    expiresAt,
    parentCheckpointId: typeof source.parentCheckpointId === "string"
      && CHECKPOINT_ID_RE.test(source.parentCheckpointId)
      ? source.parentCheckpointId : null,
    pendingToolCall: plainObject(source.pendingToolCall)
      && tokenOrNull(source.pendingToolCall.name, 128)
      ? { name: source.pendingToolCall.name } : null,
    history: plainObject(source.history)
      ? {
          messageCount: Number.isInteger(source.history.messageCount)
            ? source.history.messageCount : null,
          answerCount: Number.isInteger(source.history.answerCount)
            ? source.history.answerCount : null
        }
      : null,
    lastErrorCode: typeof source.lastErrorCode === "string"
      && CODE_RE.test(source.lastErrorCode) ? source.lastErrorCode : null,
    stall
  }
}

/** Write target: always the new MaxRouter config directory (or pinned env dir). */
export function connectionsFile() { return join(configDir(), "connections.json") }
export function legacyConnectionsFile() {
  const dir = legacyConfigDir()
  return dir ? join(dir, "connections.json") : null
}
function checkedConnections(connections) {
  if (!connections || typeof connections !== "object" || Array.isArray(connections)) throw new Error("BROWSER_CONNECTIONS_INVALID")
  const result = Object.create(null)
  for (const [site, profile] of Object.entries(connections)) {
    siteById(site)
    if (!validProfileId(profile)) throw new Error("BROWSER_CONNECTIONS_INVALID")
    result[site] = profile
  }
  return Object.freeze(result)
}
function readConnectionsFile(file) {
  const text = readBoundedLocalText(file, 32_768, { unreadable: "BROWSER_CONNECTIONS_UNREADABLE", tooLarge: "BROWSER_CONNECTIONS_INVALID" })
  if (text === null) return {}
  let data
  try { data = JSON.parse(text) } catch { throw new Error("BROWSER_CONNECTIONS_INVALID") }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 1 || !Object.hasOwn(data, "connections")) throw new Error("BROWSER_CONNECTIONS_INVALID")
  return checkedConnections(data.connections)
}
/**
 * With no explicit file, saved profile references merge the legacy
 * Multiverse config directory under the new MaxRouter one (new wins per
 * site), so existing connections survive the rename. An explicit file
 * is read alone, exactly as before.
 */
export function readHarnessConnections(file) {
  if (file !== undefined) return checkedConnections(readConnectionsFile(file))
  const legacy = legacyConnectionsFile()
  return checkedConnections({
    ...(legacy ? readConnectionsFile(legacy) : {}),
    ...readConnectionsFile(connectionsFile())
  })
}
/** Writes always land in the new directory, carrying legacy entries over. */
export async function rememberConnection(site, profile, file) {
  checkedConnections({ [site]: profile })
  if (file !== undefined)
    return persistConnections(file, () => ({ ...readHarnessConnections(file), [site]: profile }))
  return persistConnections(connectionsFile(), () => ({ ...readHarnessConnections(), [site]: profile }))
}
function agentScope(agent) {
  if (typeof agent !== "string" || !agent.trim() || agent.length > 256) throw new Error("BROWSER_INVALID_CONVERSATION")
  return digest(agent.trim())
}
function fields(input, allowed) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) throw new Error("INVALID_MESSAGES")
}
const IDENTITY_FIELDS = ["auth", "mode", "modality", "provider"]
/**
 * Validate an optional exact model-test identity. Auth is always
 * explicit: a guest proof never claims a signed-in surface or vice
 * versa, and Arena/G4F dimensions are required by normalizeClaimKey.
 * Returns a key factory for a model ID, or null for no identity.
 */
function identityKeyFactory(input) {
  if (!IDENTITY_FIELDS.some((field) => input[field] !== undefined)) return null
  const template = {
    site: input.site, model: "identity-template", auth: input.auth,
    mode: input.mode, modality: input.modality, provider: input.provider
  }
  normalizeClaimKey(template) // fails closed before any runtime is touched
  return (model) => normalizeClaimKey({ ...template, model })
}
export class BrowserHarness {
  constructor({
    connections = readHarnessConnections(),
    runtimeFactory = (site) => new BrowserRuntime(site, optionsForSite(site)),
    modelTestClaims = [], modelTestProbeFactory = null,
    checkpointStore = null, now = Date.now
  } = {}) {
    this.connections = checkedConnections(connections)
    this.runtimeFactory = runtimeFactory
    if (modelTestProbeFactory !== null && typeof modelTestProbeFactory !== "function")
      throw new Error("MODEL_TEST_OPTION_INVALID: modelTestProbeFactory must be a function")
    if (checkpointStore !== null
      && (typeof checkpointStore?.list !== "function"
        || typeof checkpointStore?.load !== "function"))
      throw new Error("BROWSER_CHECKPOINT_INVALID: checkpointStore must provide list/load")
    this.modelTestProbeFactory = modelTestProbeFactory
    this.checkpointStore = checkpointStore
    this.now = now
    // In-memory claim store; hosts persist via exportModelTestClaims()
    // and re-seed with modelTestClaims. Evidence is hashes/counts only.
    this.claimStore = createClaimStore(modelTestClaims)
    this.discoveryErrors = new Map()
    this.modelTestsInFlight = new Set()
    this.runtimes = new Map()
    this.closed = false
    this.pending = 0
  }
  /**
   * Last model-discovery failure for a site, in the sanitized
   * lastDiscoveryError shape, or null. The harness record (set by
   * models()/modelTest L0) is authoritative; a runtime-reported value
   * is only read, sanitized, before the harness has attempted
   * discovery itself. Reading this never creates a runtime/browser.
   */
  lastDiscoveryError(site) {
    siteById(site)
    if (this.discoveryErrors.has(site)) {
      const recorded = this.discoveryErrors.get(site)
      return recorded ? { ...recorded } : null
    }
    const runtime = this.runtimes.get(site)
    if (!runtime) return null
    try {
      const raw = typeof runtime.lastDiscoveryError === "function"
        ? runtime.lastDiscoveryError() : runtime.lastDiscoveryError
      return discoveryErrorShape(raw, site, this.now())
    } catch { return null }
  }
  recordDiscovery(site, error) {
    this.discoveryErrors.set(site, error === null ? null
      : discoveryErrorShape({ code: errorCode(error), at: this.now() }, site, this.now()))
  }
  testedFor(key) {
    if (!key) return { ...UNTESTED }
    const claim = this.claimStore.get(key)
    return claim
      ? modelTestCapabilityFlags(claim, { now: this.now() })
      : { ...UNTESTED }
  }
  // Offline map facts for readiness/status. A broken local config
  // must not masquerade as "map missing": its code rides along as
  // configError and as the mapping error, defaults never substituted.
  siteMapping(site) {
    try {
      const mapping = mappingReport(site, selectorMap(site, optionsForSite(site.id).selectors))
      const error = mapping.chatReady ? null
        : mapping.missing.length === 1 && /^[A-Z][A-Z0-9_]+$/.test(mapping.missing[0])
          ? mapping.missing[0] : "BROWSER_MAPPING_REQUIRED"
      return { mappingReady: mapping.chatReady, mapping: { ...mapping, error } }
    } catch (error) {
      const code = String(error?.message || "").split(":", 1)[0]
      const named = /^[A-Z][A-Z0-9_]+$/.test(code) ? code : "BROWSER_CONFIG_UNREADABLE"
      return { mappingReady: false,
        ...(code !== "BROWSER_MAPPING_REQUIRED" ? { configError: named } : {}),
        mapping: { chatReady: false, pickerReady: false, missing: [named], error: named } }
    }
  }
  // Configured owner tool opt-ins for readiness; a broken config
  // reads as none here (siteMapping already names the config error).
  toolOptInsFor(siteId) {
    try { return optionsForSite(siteId).toolOptIns ?? [] } catch { return [] }
  }
  listSites() {
    return SITES.map((site) => {
      const { mappingReady, configError, mapping } = this.siteMapping(site)
      return {
        id: site.id, name: site.label,
        connectionConfigured: Object.hasOwn(this.connections, site.id),
        mappingReady, ...(configError ? { configError } : {}),
        // Per-site readiness (no exact model identity here): tier
        // untested, tool_call reason, map state, one next action.
        readiness: modelReadiness({ site: site.id, mapping, now: this.now(), toolOptIns: this.toolOptInsFor(site.id) }),
        liveChatVerified: false,
        // Site-level capability baseline: no exact model identity, so
        // no tested tier is claimed here.
        capabilities: capabilities(),
        lastDiscoveryError: this.lastDiscoveryError(site.id)
      }
    })
  }
  connection(site) {
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    siteById(site)
    const profile = this.connections[site]
    if (!profile) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (!this.runtimes.has(site)) this.runtimes.set(site, this.runtimeFactory(site))
    return { runtime: this.runtimes.get(site), profile }
  }
  async run(operation) {
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (this.pending >= MAX_HARNESS_CALLS) throw new Error("BROWSER_SESSION_CAPACITY")
    this.pending++
    try { return await operation() } finally { this.pending-- }
  }
  async models(input, signal) {
    fields(input, ["site", ...IDENTITY_FIELDS])
    const keyFor = identityKeyFactory(input)
    signal?.throwIfAborted()
    return this.run(async () => {
      const { runtime, profile } = this.connection(input.site)
      let models
      try {
        models = await runtime.models(profile, signal)
      } catch (error) {
        this.recordDiscovery(input.site, error)
        throw error
      }
      signal?.throwIfAborted()
      this.recordDiscovery(input.site, null)
      const toolOptIns = this.toolOptInsFor(input.site)
      return {
        site: input.site,
        // Only id/name leave the harness, plus validated tested flags
        // and a live config owner tool opt-in (below). Runtime-supplied
        // capability/tested/opt-in claims are never passed through.
        models: [...models.values()].map((entry) => {
          const { id, name } = entry ?? {}
          // Forward the catalogue row's legacyId + modelTestFlags
          // (DSH bridge migration/labels). Row flags pass the one
          // strict validator shared with the provider
          // (testedFlagsOf): level bounds, every tier/claim flag
          // consistent with the level, and a live, claim-bounded
          // expiry — anything forged, inconsistent or expired reads
          // untested, never a partial claim. An exact-identity claim
          // still outranks row flags.
          const legacyId = typeof entry?.legacyId === "string"
            && /^ui-[0-9a-f]{32}$/.test(entry.legacyId) ? entry.legacyId : null
          const flags = testedFlagsOf(entry, this.now())
          const tested = keyFor ? this.testedFor(keyFor(id)) : flags
          // Owner tool opt-in (model-tests.mjs): forwarded only from
          // this site's validated config for this exact scoped
          // identity, never from the catalogue row, and never over
          // L4 proof or a recorded marker failure — mirroring
          // provider.modelRecords so DSH labels it exactly like the
          // OpenCode faces ("tools untested, owner enabled").
          const optIn = tested.toolCallClaim === true || tested.failed === true
            ? null : activeToolOptIn(toolOptIns, id, this.now())
          return { id, name, tested, modelTestFlags: tested,
            ...(legacyId ? { legacyId } : {}),
            ...(optIn ? { toolOptIn: { ...optIn } } : {}) }
        }),
        capabilities: capabilities(),
        lastDiscoveryError: null
      }
    })
  }
  async chat(input, signal) {
    fields(input, ["site", "model", "messages", "conversationId", "agent", "tools", "toolChoice", "parallelToolCalls", "metadata"])
    // Host metadata carries routing hints only (Arena section/intent/
    // explicit owner choice); the runtime validates every hint value
    // and fails closed on unknown ones. Shape is bounded here so a
    // malformed blob never reaches the dispatch boundary.
    if (input.metadata !== undefined
      && (!plainObject(input.metadata)
        || JSON.stringify(input.metadata).length > 4096))
      throw new Error("INVALID_MESSAGES")
    if (!validConversationKey(input.conversationId)) throw new Error("BROWSER_INVALID_CONVERSATION")
    const agent = agentScope(input.agent)
    signal?.throwIfAborted()
    return this.run(async () => {
      const { runtime, profile } = this.connection(input.site)
      // Tool schemas/choice are validated by the shared bridge layer in the
      // runtime (normalizeToolRequest); the harness only forwards them under
      // the host contract names. Calls stay sequential regardless of
      // parallelToolCalls: one marker envelope per turn, host executes.
      const result = await runtime.chatTurn(profile, {
        model: input.model, messages: input.messages,
        ...(input.tools === undefined ? {} : { tools: input.tools }),
        ...(input.toolChoice === undefined ? {} : { tool_choice: input.toolChoice }),
        ...(input.parallelToolCalls === undefined ? {} : { parallel_tool_calls: input.parallelToolCalls }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata })
      }, signal, { key: input.conversationId, agent })
      if (!plainObject(result)) return result
      // Honesty fields are harness-owned: a runtime result cannot
      // upgrade the bridge to native or claim a tested tier (chat
      // carries no auth identity, so tested stays at baseline).
      // Arena routing crosses only in its sanitized coded shape.
      const { arenaRouting: _rawRouting, ...rest } = result
      const arena = sanitizedArenaRouting(result)
      return { ...rest, ...(arena ?? {}),
        toolBridge: { ...TOOL_BRIDGE }, capabilities: capabilities() }
    })
  }
  modelTestResult({ key, claim, status, code, dispatched, results, extra = {} }) {
    const tested = modelTestCapabilityFlags(claim, { now: this.now() })
    return {
      site: key.site, key: { ...key }, keyId: claim.keyId,
      status, code, dispatched, results,
      claim: claimSummary(claim, { now: this.now() }),
      tested, capabilities: capabilities(tested),
      lastDiscoveryError: this.lastDiscoveryError(key.site),
      ...extra
    }
  }
  /**
   * Run the tiered model-test protocol (L0 Listed .. L5 Coding loop)
   * for one exact identity. Default upTo=1 is dispatch-free; upTo>=2
   * explicitly opts into sending nonce turns, and L5 into a host
   * disposable-workspace coding loop. `level` runs one tier and can
   * never skip ahead of the proven claim.
   *
   * The probe comes from the host's modelTestProbeFactory(site,
   * profile, signal) or the runtime's modelTestProbe(profile, signal)
   * (model-tests.mjs probe interface; it must honor the signal).
   * BrowserRuntime supplies that probe for L0-L4 (listModels,
   * selectModel, sendTurn, sendToolResult, with honest dispatch/
   * answer-count/completion fields from the actual turns); its
   * runCodingLoop is deliberately absent (probe.unsupported), so L5
   * still needs a host disposable-workspace coding-loop probe. When
   * no probe supplies a tier's required methods this fails closed
   * as blocked MODEL_TEST_PROBE_UNAVAILABLE: nothing is dispatched,
   * no claim is created, downgraded or advanced.
   */
  async modelTest(input, signal) {
    fields(input, ["site", "model", ...IDENTITY_FIELDS, "upTo", "level"])
    if (input.upTo !== undefined && input.level !== undefined)
      throw new Error("MODEL_TEST_OPTION_INVALID: pass upTo or level, not both")
    const level = input.level
    const upTo = level === undefined ? (input.upTo ?? 1) : level
    if (!Number.isInteger(upTo) || upTo < 0 || upTo > 5)
      throw new Error("MODEL_TEST_OPTION_INVALID: tier out of bounds")
    const key = normalizeClaimKey({
      site: input.site, model: input.model, auth: input.auth,
      mode: input.mode, modality: input.modality, provider: input.provider
    })
    signal?.throwIfAborted()
    const claim = this.claimStore.get(key)
      ?? createClaim(key, { now: this.now() })
    if (level !== undefined) {
      const gate = canRunTier(claim, level, this.now())
      if (!gate.ok) return this.modelTestResult({
        key, claim, status: "blocked", code: gate.code, dispatched: false,
        results: [{
          level, tierId: MODEL_TEST_TIERS[level].id, status: "blocked",
          code: gate.code, dispatched: false, evidence: null
        }]
      })
    }
    if (this.modelTestsInFlight.has(claim.keyId))
      throw new Error("MODEL_TEST_IN_PROGRESS: a model test for this exact identity is already running")
    this.modelTestsInFlight.add(claim.keyId)
    try {
      return await this.run(async () => {
        const { runtime, profile } = this.connection(input.site)
        const tiers = level === undefined
          ? Array.from({ length: upTo + 1 }, (_, tier) => tier) : [level]
        const required = [...new Set(tiers.flatMap((tier) => TIER_PROBE_METHODS[tier]))]
        let probe = null, causeCode = null
        try {
          if (this.modelTestProbeFactory)
            probe = await this.modelTestProbeFactory(input.site, profile, signal)
          else if (typeof runtime.modelTestProbe === "function")
            probe = await runtime.modelTestProbe(profile, signal)
        } catch (error) {
          if (signal?.aborted) throw error
          causeCode = errorCode(error)
        }
        signal?.throwIfAborted()
        const missingProbeMethods = required
          .filter((method) => typeof probe?.[method] !== "function")
        if (missingProbeMethods.length) return this.modelTestResult({
          key, claim, status: "blocked", code: "MODEL_TEST_PROBE_UNAVAILABLE",
          dispatched: false, results: [],
          extra: {
            missingProbeMethods,
            ...(causeCode ? { causeCode } : {})
          }
        })
        const outcome = level === undefined
          ? await runModelTestProtocol({ claim, probe, upTo, now: this.now() })
          : await (async () => {
              const result = await runModelTestTier({
                claim, level, probe, now: this.now()
              })
              return { claim: result.claim, results: [result] }
            })()
        this.claimStore.put(outcome.claim)
        // L0 is a discovery read: its outcome updates lastDiscoveryError.
        const listed = outcome.results.find((result) => result.level === 0)
        if (listed) {
          if (listed.status === "pass") this.recordDiscovery(input.site, null)
          else if (listed.code)
            this.recordDiscovery(input.site, new Error(listed.code))
        }
        signal?.throwIfAborted()
        const results = outcome.results.map((result) => ({
          level: result.level, tierId: MODEL_TEST_TIERS[result.level].id,
          status: result.status, code: result.code,
          dispatched: result.dispatched, evidence: result.evidence
        }))
        const last = results.at(-1)
        return this.modelTestResult({
          key, claim: outcome.claim,
          status: last?.status ?? "blocked", code: last?.code ?? null,
          dispatched: results.some((result) => result.dispatched),
          results
        })
      })
    } finally { this.modelTestsInFlight.delete(claim.keyId) }
  }
  /** Claims for host persistence (hashes/counts/flags evidence only). */
  exportModelTestClaims() { return this.claimStore.list() }
  /**
   * Read-only checkpoint/stall/discovery status for a configured
   * site. Never creates a runtime or browser, never resumes, replays
   * or deletes anything. With conversationId+agent the checkpoint is
   * attributed by exact identity hashes and its detail reported;
   * without them only aggregate counts are reported — checkpoint
   * and stall stay null and no checkpoint is even loaded, so an
   * unattributed caller cannot learn another agent namespace's
   * checkpoint ID, model, phase, pending tool or stall state.
   * Optional model+auth identity adds exact tested flags. Corrupt
   * checkpoints are counted, never trusted or attributed.
   */
  async status(input, signal) {
    fields(input, ["site", "conversationId", "agent", "model", ...IDENTITY_FIELDS])
    siteById(input.site)
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    const profile = this.connections[input.site]
    if (!profile) throw new Error("BROWSER_LOGIN_REQUIRED")
    const attributed = input.conversationId !== undefined || input.agent !== undefined
    let agent = null
    if (attributed) {
      if (!validConversationKey(input.conversationId))
        throw new Error("BROWSER_INVALID_CONVERSATION")
      agent = agentScope(input.agent)
    }
    let tested = { ...UNTESTED }, identityKey = null
    if (input.model !== undefined || IDENTITY_FIELDS.some((field) => input[field] !== undefined)) {
      if (input.model === undefined || input.auth === undefined)
        throw new Error("MODEL_TEST_KEY_INVALID: status tested flags need model and auth")
      identityKey = normalizeClaimKey({
        site: input.site, model: input.model, auth: input.auth,
        mode: input.mode, modality: input.modality, provider: input.provider
      })
      tested = this.testedFor(identityKey)
    }
    signal?.throwIfAborted()
    return this.run(async () => {
      const runtime = this.runtimes.get(input.site)
      const store = this.checkpointStore
        ?? (typeof runtime?.store === "function" ? runtime.store() : null)
        ?? new CheckpointStore()
      if (typeof store?.list !== "function" || typeof store?.load !== "function")
        throw new Error("BROWSER_CHECKPOINT_INVALID: checkpoint store must provide list/load")
      const listed = await store.list(input.site)
      signal?.throwIfAborted()
      if (!Array.isArray(listed))
        throw new Error("BROWSER_CHECKPOINT_INVALID: checkpoint list is invalid")
      const now = this.now()
      const checkpoints = { total: listed.length, corrupt: 0, expired: 0, byPhase: {} }
      for (const entry of listed) {
        if (!plainObject(entry) || entry.corrupt) { checkpoints.corrupt++; continue }
        if (entry.expired === true
          || (Number.isFinite(entry.expiresAt) && entry.expiresAt <= now))
          checkpoints.expired++
        if (CHECKPOINT_PHASES.includes(entry.phase))
          checkpoints.byPhase[entry.phase] = (checkpoints.byPhase[entry.phase] ?? 0) + 1
      }
      const candidates = listed
        .filter((entry) => plainObject(entry) && !entry.corrupt
          && typeof entry.checkpointId === "string"
          && CHECKPOINT_ID_RE.test(entry.checkpointId))
        .sort((a, b) => (finiteOrNull(b.updatedAt) ?? 0) - (finiteOrNull(a.updatedAt) ?? 0))
      let checkpoint = null
      if (attributed) {
        const profileHash = digest(`profile\0${input.site}\0${profile}`)
        const conversationKeyHash = digest(`conversation\0${agent}\0${input.conversationId}`)
        const agentHash = digest(`agent\0${agent}`)
        for (const entry of candidates) {
          let loaded
          try {
            loaded = await store.load(input.site, entry.checkpointId, { allowExpired: true })
          } catch { continue } // corrupt/expired evidence: counted, not attributed
          if (plainObject(loaded) && loaded.siteId === input.site
            && loaded.profileHash === profileHash
            && loaded.conversationKeyHash === conversationKeyHash
            && loaded.agentHash === agentHash) {
            checkpoint = checkpointSummary(loaded, input.site, now)
            break
          }
        }
      }
      // Unattributed: aggregates only (checkpoints counts above).
      // checkpoint/stall remain null; detail requires the exact
      // conversationId+agent namespace that owns it.
      const stall = checkpoint?.stall
        ? {
            ...checkpoint.stall,
            challengeWaiting: checkpoint.stall.kind === "challenge",
            paused: checkpoint.phase === "paused-challenge"
              || checkpoint.phase === "paused-login",
            resumable: checkpoint.resumable,
            checkpointId: checkpoint.checkpointId,
            phase: checkpoint.phase
          }
        : null
      const site = this.listSites().find((entry) => entry.id === input.site)
      const { mapping } = this.siteMapping(siteById(input.site))
      return {
        site: input.site, connectionConfigured: true, attributed,
        mappingReady: site.mappingReady,
        ...(site.configError ? { configError: site.configError } : {}),
        // Per-model readiness: exact tier/tool_call reason/next action
        // when model+auth identity was supplied, identity-required
        // (no claim made) otherwise. Map state always named.
        readiness: modelReadiness({
          site: input.site, mapping, tested, now: this.now(),
          toolOptIns: this.toolOptInsFor(input.site),
          ...(identityKey ? { model: identityKey.model, auth: identityKey.auth,
            mode: identityKey.mode, modality: identityKey.modality,
            provider: identityKey.provider } : {})
        }),
        liveChatVerified: false,
        capabilities: capabilities(tested), tested,
        toolBridge: { ...TOOL_BRIDGE },
        lastDiscoveryError: this.lastDiscoveryError(input.site),
        checkpoint, stall, checkpoints
      }
    })
  }
  async closeConversation(input, signal) {
    fields(input, ["site", "conversationId", "agent"])
    if (!validConversationKey(input.conversationId)) throw new Error("BROWSER_INVALID_CONVERSATION")
    const agent = agentScope(input.agent)
    signal?.throwIfAborted()
    return this.run(async () => {
      const { runtime, profile } = this.connection(input.site)
      return { closed: await runtime.closeConversation(profile, input.conversationId, agent, signal), message: runtime.reuseConnectedTab ? "Local conversation closed; the connected website tab stays open. Website history is not deleted." : "Only the local tab is closed; website history is not deleted." }
    })
  }
  dispose() {
    if (this.disposing) return this.disposing
    this.closed = true
    this.disposing = (async () => {
      await Promise.allSettled([...this.runtimes.values()].map((runtime) => runtime.dispose()))
      this.runtimes.clear()
    })()
    return this.disposing
  }
}
