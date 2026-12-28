// Local agent adapter over the same browser runtime. No second transport.
//
// Capability honesty contract: website models have no native tool
// calling and no native streaming here. Host tools run through the
// sequential text-marker bridge (one call per turn, host executes),
// and a model is only ever "tested" at the tier proven for its exact
// model-tests identity key (site/mode/modality/provider/model/auth).
// Discovery alone proves no tier: without an exact identity, tested
// flags are the all-false baseline.
//
// Multi-account (lane B1): when an accountRegistry is supplied, every
// call resolves its account explicitly first (omitted `account` =
// the site's active account; an explicit selector must be the stable
// account ID), routes to that account's isolated profile under a
// lease, and advertises/selects only account-scoped ui3 model ids
// (the ui2 base is translated back for the runtime and is never a
// selection). Claims, catalogues, discovery errors and conversations
// are per account because the profile is. Without a registry the
// legacy single-connection behaviour is unchanged, and an `account`
// selector is refused precisely instead of being ignored.
import { existsSync, lstatSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { configDir, legacyConfigDir, previousConfigDir, optionsForSite } from "./config.mjs"
import { existingBrowserEnabled } from "./options.mjs"
import { persistConnections } from "./connection-store.mjs"
import { validProfileId, profileRoot } from "./profiles.mjs"
import {
  parseAccountRegistry, profileIdForAccount, AccountLeases,
  throwIfAccountOperationAborted, accountRemovedError
} from "./accounts.mjs"
import {
  resolveHostAccount, accountsProjection, accountModelIdentity,
  isAccountModelId, loadAccountRegistry
} from "./host-accounts.mjs"
import { AccountManagement, ACCOUNT_CONNECT_METHODS } from "./account-management.mjs"
import { readBoundedLocalText } from "./local-text.mjs"
import { BrowserRuntime } from "./runtime.mjs"
import {
  EXISTING_BROWSER_CHAT_SITES, EXISTING_BROWSER_PROFILE_ID,
  ExistingBrowserRuntime
} from "./existing-browser.mjs"
import { SITES, siteById, selectorMap, mappingReport, failClosedSiteDetail, failClosedSiteError } from "./sites.mjs"
import { modelReadiness, accountReadiness } from "../doctor.mjs"
import { digest, validConversationKey } from "./conversations.mjs"
import { CheckpointStore, CHECKPOINT_PHASES } from "./checkpoint.mjs"
import { testedFlagsOf, sanitizedArenaRouting, sanitizedGuardState, capToolClaimFlags, isAllowlistedFailureCode } from "./provider.mjs"
import { createModelIdentity, arenaToolClaimEligible, classifyModelId, stripCapabilitySuffix, boundedDisplayText } from "./model-identity.mjs"
import {
  MODEL_TEST_TIERS, normalizeClaimKey, createClaim, createClaimStore,
  canRunTier, claimSummary, modelTestCapabilityFlags, combinedClaimFlags,
  runModelTestTier, runModelTestProtocol, activeToolOptIn
} from "./model-tests.mjs"
import {
  modelTestClaimsFile, readModelTestClaims, persistModelTestClaims
} from "./claim-store.mjs"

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
    // Explicit, never omitted: a host/gateway that defaults a
    // missing tool_call to true must not advertise tools for an
    // untested model. True only on validated L4+ tested flags;
    // a per-model owner opt-in is labelled on the model row
    // itself (toolOptIn), not upgraded here.
    tool_call: tested?.toolCallClaim === true,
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
  const candidates = [error?.checkpointCode, error?.code,
    String(error?.message || "").split(":", 1)[0].trim()]
  // Same ranking as provider safeFailure: a precise allowlisted
  // code wins over the ambient challengeWaiting/hostAborted flags
  // riding the same error (they describe the surroundings, not
  // necessarily this failure). The one exception is a timing-only
  // code, which names no cause: then the flags name it, so a host
  // timeout during a human challenge still reads as the challenge.
  const timingOnly = new Set(["BROWSER_UI_TIMEOUT",
    "BROWSER_HOST_TURN_TIMEOUT", "BROWSER_QUEUE_TIMEOUT",
    "BROWSER_CANCELLED"])
  for (const candidate of candidates)
    if (isAllowlistedFailureCode(candidate)
      && !timingOnly.has(candidate)) return candidate
  if (error?.challengeWaiting) return "BROWSER_CAPTCHA_REQUIRED"
  if (error?.hostAborted || error?.name === "AbortError") return "BROWSER_CANCELLED"
  if (error?.name === "TimeoutError") return "BROWSER_UI_TIMEOUT"
  for (const candidate of candidates)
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
  const detail = code === "EXISTING_BROWSER_SITE_UNSUPPORTED"
    ? failClosedSiteDetail(site, "discovery")
    : code === "BROWSER_MAPPING_REQUIRED"
      ? failClosedSiteDetail(site, "discovery", "isolated")
      // H57-1: a mode-pin refusal is a discovery stop too; name
      // its stage and exact step, never a bare code.
      : code === "BROWSER_SESSION_MODE_CHANGED"
        ? { innerStage: "session-mode-pin",
            nextStep: "restart or re-register the MaxRouter host "
              + "to pin the new existingBrowser mode, or set "
              + "existingBrowser back to the pinned value, then "
              + "refresh models; nothing was dispatched" }
        : null
  return {
    code, site, operation: "models",
    ...(detail ? { innerStage: detail.innerStage,
      nextStep: detail.nextStep } : {}),
    at: Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : now,
    automaticRetry: false
  }
}
/**
 * The discoveryState shape, everywhere it surfaces:
 * { state: "discovering"|"failed"|"idle", partial, site,
 *   operation: "models", startedAt?/code?/at?, automaticRetry: false }.
 * "discovering" is the precise partial state: a host list read
 * while discovery runs may legitimately miss this site, and that
 * absence is not proof the site offers no models. A runtime that
 * cannot report it (or reports a forged shape) reads idle, never
 * partial on unproven evidence.
 */
function discoveryStateShape(raw, site) {
  const idle = { state: "idle", partial: false, site,
    operation: "models", automaticRetry: false }
  if (!plainObject(raw) || raw.site !== site) return idle
  if (raw.state === "discovering" && raw.partial === true)
    return { state: "discovering", partial: true, site,
      operation: "models",
      startedAt: Number.isFinite(raw.startedAt) && raw.startedAt >= 0
        ? raw.startedAt : null,
      automaticRetry: false }
  if (raw.state === "failed" && raw.partial === false
    && typeof raw.code === "string" && CODE_RE.test(raw.code))
    return { state: "failed", partial: false, site,
      operation: "models", code: raw.code,
      at: Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : null,
      automaticRetry: false }
  return idle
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
  // Profile references select which signed-in session a site uses,
  // so connections.json gets the same trust refusal as browser.json:
  // a symlinked, foreign-owned or world-writable file (or directory)
  // is never honored, on either the current or the legacy path.
  const text = readBoundedLocalText(file, 32_768, { unreadable: "BROWSER_CONNECTIONS_UNREADABLE", tooLarge: "BROWSER_CONNECTIONS_INVALID", untrusted: "BROWSER_CONNECTIONS_UNTRUSTED" })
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
  const previous = previousConfigDir()
  return checkedConnections({
    ...(legacy ? readConnectionsFile(legacy) : {}),
    ...(previous ? readConnectionsFile(join(previous, "connections.json")) : {}),
    ...readConnectionsFile(connectionsFile())
  })
}
/**
 * Forget one legacy connection pointer (account removal): the map
 * is rewritten without that site, but only when it still points at
 * exactly this profile — another account's pointer is never
 * cleared. The profile directory itself is untouched here.
 * With no explicit file every layer of the merged read is cleared,
 * lowest precedence first: rewriting only the current file left a
 * migrated account's legacy/previous pointer in place, and the
 * next merged read resurrected the removed account. A lower layer
 * that does not exist is never created just to forget from it.
 */
export async function forgetConnection(site, profile, file) {
  checkedConnections({ [site]: profile })
  const write = (current) => {
    if (current[site] !== profile) return current
    const next = { ...current }
    delete next[site]
    return next
  }
  if (file !== undefined)
    return persistConnections(file, () => write(readHarnessConnections(file)))
  const legacy = legacyConnectionsFile()
  const previous = previousConfigDir()
  const lowerFiles = [
    ...(legacy ? [legacy] : []),
    ...(previous ? [join(previous, "connections.json")] : [])
  ]
  for (const lower of lowerFiles) {
    if (!existsSync(lower)) continue
    if (readConnectionsFile(lower)[site] !== profile) continue
    await persistConnections(lower,
      () => write(readConnectionsFile(lower)))
  }
  return persistConnections(connectionsFile(), () => write(readHarnessConnections()))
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
const sessionModeName = (existingBrowser) =>
  existingBrowser ? "existing-browser" : "isolated-profile"
/**
 * H57-1: the per-site runtime is created once and cached, so its
 * session mode (already-open tab session vs isolated profile) is
 * pinned at creation. existingBrowser is live config: flipping it
 * mid-session must never pair the cached runtime with the other
 * mode's profile/account and dispatch through the wrong browser
 * session. The flip refuses precisely, before any dispatch, until
 * the host restarts (new pin) or the config flips back.
 */
function sessionModeChangedError(site, operation, pinned, current) {
  const pinnedMode = sessionModeName(pinned)
  const currentMode = sessionModeName(current)
  const nextStep = "restart or re-register the MaxRouter host so "
    + `${site} is pinned to the ${currentMode} session, or set `
    + `existingBrowser back to ${pinned ? "true" : "false"} for `
    + `${site} to keep the pinned ${pinnedMode} session, then send `
    + "a new deliberate request; nothing was dispatched and no "
    + "automatic retry was sent"
  const error = new Error("BROWSER_SESSION_MODE_CHANGED: "
    + `existingBrowser for ${site} changed after this host pinned `
    + `its ${pinnedMode} session; the live config now selects the `
    + `${currentMode} session, so this ${operation} was refused `
    + "instead of dispatching through the wrong browser "
    + `session/account. Inner stage: session-mode-pin. `
    + `Next step: ${nextStep}.`)
  error.code = "BROWSER_SESSION_MODE_CHANGED"
  error.innerStage = "session-mode-pin"
  error.nextStep = nextStep
  error.site = site
  error.operation = operation
  error.pinnedMode = pinnedMode
  error.currentMode = currentMode
  error.dispatchAttempted = false
  error.dispatched = false
  error.notDispatched = true
  error.automaticRetry = false
  return error
}
export class BrowserHarness {
  constructor({
    connections = readHarnessConnections(),
    // The pinned mode rides into the factory: re-reading live
    // config here could build the other runtime class than the
    // mode connection() resolved and pinned for this site.
    runtimeFactory = (site, existingBrowser) => {
      const options = optionsForSite(site)
      const mode = typeof existingBrowser === "boolean"
        ? existingBrowser : existingBrowserEnabled(options)
      const pinned = { ...options, existingBrowser: mode }
      return mode
        ? new ExistingBrowserRuntime(site, pinned)
        : new BrowserRuntime(site, pinned)
    },
    modelTestClaims = [], modelTestClaimsFile = null,
    modelTestProbeFactory = null,
    checkpointStore = null, now = Date.now,
    accountRegistry = null, accountLeases = null, accountConnected = null,
    accountStore = null
  } = {}) {
    this.connections = checkedConnections(connections)
    this.runtimeFactory = runtimeFactory
    // Strict parse: a malformed registry fails construction closed
    // instead of routing turns to a guessed account.
    this.accountRegistry = accountRegistry === null
      ? null : parseAccountRegistry(accountRegistry)
    if (accountLeases !== null
      && (typeof accountLeases?.acquire !== "function"
        || typeof accountLeases?.isInUse !== "function"))
      throw new Error("BROWSER_ACCOUNT_INVALID: accountLeases must provide acquire/isInUse")
    this.accountLeases = accountLeases
      ?? (this.accountRegistry ? new AccountLeases() : null)
    if (accountConnected !== null && typeof accountConnected !== "function")
      throw new Error("BROWSER_ACCOUNT_INVALID: accountConnected must be a function")
    this.accountConnected = accountConnected
    // Durable registry store for account management actions
    // (maxrouter_accounts). Without it management refuses precisely
    // instead of mutating a snapshot that would vanish on restart.
    if (accountStore !== null
      && (typeof accountStore?.load !== "function"
        || typeof accountStore?.initializeFromLegacy !== "function"))
      throw new Error("BROWSER_ACCOUNT_INVALID: accountStore must be an AccountRegistryStore")
    this.accountStore = accountStore
    this.accountManagement = accountStore ? new AccountManagement({
      store: accountStore,
      connections: () => this.connections,
      connectedFor: accountConnected
        ? (siteId, account) => accountConnected(siteId, account) : null,
      forgetConnection: async (siteId, profileId) => {
        if (this.connections[siteId] !== profileId) return
        const next = { ...this.connections }
        delete next[siteId]
        this.connections = Object.freeze(next)
        await forgetConnection(siteId, profileId)
      }
    }) : null
    // Account-management operations serialize on this tail and each
    // executed operation takes the next snapshot generation (cycle
    // 21 H20-1): run() only bounds pending calls, it does not queue
    // them, so a slow list used to finish after a concurrent
    // remove/disable and assign its older registry snapshot over
    // the newer one, resurrecting the removed/disabled account in
    // this host. Serial execution makes every operation read the
    // durable registry after the previous one committed, and the
    // generation guard refuses any snapshot that is not the newest
    // executed operation's, so removals/disables always win.
    this.accountsTail = Promise.resolve()
    this.accountRegistryGeneration = 0
    // Per-account catalogue identity cache: site\0accountId ->
    // Map(ui3 -> baseModelId), from this account's own discovery.
    this.accountCatalogues = new Map()
    if (modelTestProbeFactory !== null && typeof modelTestProbeFactory !== "function")
      throw new Error("MODEL_TEST_OPTION_INVALID: modelTestProbeFactory must be a function")
    if (checkpointStore !== null
      && (typeof checkpointStore?.list !== "function"
        || typeof checkpointStore?.load !== "function"))
      throw new Error("BROWSER_CHECKPOINT_INVALID: checkpointStore must provide list/load")
    this.modelTestProbeFactory = modelTestProbeFactory
    this.checkpointStore = checkpointStore
    this.now = now
    // Claim store seeded from explicit modelTestClaims plus, when a
    // claims file is configured (the shipped MCP/DSH factory always
    // configures the shared config-dir file), the durable claims on
    // disk. A corrupt/untrusted file fails construction closed and
    // is never overwritten. Direct construction without a file stays
    // in-memory; exportModelTestClaims() remains the host seam.
    if (modelTestClaimsFile !== null
        && (typeof modelTestClaimsFile !== "string" || !modelTestClaimsFile))
      throw new Error("MODEL_TEST_OPTION_INVALID: modelTestClaimsFile must be a path or null")
    this.modelTestClaimsFile = modelTestClaimsFile
    const seeded = modelTestClaimsFile
      ? readModelTestClaims(modelTestClaimsFile, { now: this.now() })
      : []
    this.claimStore = createClaimStore([...seeded, ...modelTestClaims],
      { now: this.now })
    this.discoveryErrors = new Map()
    this.modelTestsInFlight = new Set()
    this.runtimes = new Map()
    // H57-1 session-mode pin per site: the existingBrowser value
    // the cached runtime was created under (see
    // sessionModeChangedError). Set only after the factory
    // succeeds, so a failed creation pins nothing.
    this.runtimeModes = new Map()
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
  // Discovery errors are per account in registry mode: one account's
  // failed discovery never labels another account (or the site).
  discoveryKey(site, accountId = null) {
    return accountId ? `${site}\0${accountId}` : site
  }
  lastDiscoveryError(site, selector = null) {
    siteById(site)
    let accountId = null
    // Existing-browser discovery is site-scoped (one tab session),
    // never an account's: a registry existing for other sites must
    // not hide it behind the active account's key.
    if (this.accountRegistry
      && !(selector == null && this.existingBrowserFor(site))) {
      try {
        accountId = resolveHostAccount(
          this.accountRegistry, site, selector ?? undefined,
          { requireEnabled: false }).id
      } catch { return null }
    }
    const key = this.discoveryKey(site, accountId)
    if (this.discoveryErrors.has(key)) {
      const recorded = this.discoveryErrors.get(key)
      return recorded ? { ...recorded } : null
    }
    if (accountId) return null // runtime record is site-wide; never attribute it to an account
    const runtime = this.runtimes.get(site)
    if (!runtime) return null
    try {
      const raw = typeof runtime.lastDiscoveryError === "function"
        ? runtime.lastDiscoveryError() : runtime.lastDiscoveryError
      return discoveryErrorShape(raw, site, this.now())
    } catch { return null }
  }
  // Precise partial discovery state for one site/profile, read
  // from the already-created runtime only: reading this never
  // creates a runtime/browser, and another profile's discovery
  // never labels this one partial.
  discoveryState(site, profile = null) {
    siteById(site)
    const runtime = this.runtimes.get(site)
    if (!runtime || typeof runtime.discoveryState !== "function")
      return discoveryStateShape(null, site)
    try { return discoveryStateShape(runtime.discoveryState(profile), site) }
    catch { return discoveryStateShape(null, site) }
  }
  recordDiscovery(site, error, accountId = null) {
    this.discoveryErrors.set(this.discoveryKey(site, accountId), error === null ? null
      : discoveryErrorShape({ code: errorCode(error), at: this.now() }, site, this.now()))
  }
  // Connection state for one account. "connected" means this
  // account's isolated profile exists locally (the migrated legacy
  // connection, or a profile directory a connect flow created); it
  // does not prove the website session is still signed in — that
  // surfaces precisely at discovery/dispatch. The profile reference
  // itself never leaves this layer.
  accountState(siteId, account) {
    if (!account.enabled) return "disabled"
    if (this.accountConnected)
      return this.accountConnected(siteId, account) ? "connected" : "not-connected"
    const profile = profileIdForAccount(this.accountRegistry, siteId, account.id)
    if (this.connections[siteId] === profile) return "connected"
    // P11: mere existence of the profile path is not a
    // connection. An empty directory (a connect that created
    // the folder and died before the browser ever ran), a
    // regular file, or a symlink planted at the profile path
    // all read "connected" and routed turns at a session that
    // does not exist. Connected requires a real, non-symlink
    // directory holding browser profile content; sign-in state
    // itself still surfaces precisely at discovery/dispatch.
    try {
      const dir = join(profileRoot(), siteId, profile)
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink())
        return "not-connected"
      return readdirSync(dir).length > 0
        ? "connected" : "not-connected"
    } catch { return "not-connected" }
  }
  accountView(account) {
    return account ? {
      accountId: account.id, label: account.label,
      slot: account.slot, active: account.isActive
    } : undefined
  }
  // Explicit account resolution before any routing. Returns null in
  // legacy mode (where a selector is refused, never ignored).
  resolveAccount(siteId, selector, { requireEnabled = true, requireConnected = true } = {}) {
    if (!this.accountRegistry) {
      if (selector !== undefined && selector !== null)
        throw new Error("BROWSER_ACCOUNT_NOT_FOUND: no account registry is configured; the account selector cannot be resolved")
      return null
    }
    const account = resolveHostAccount(
      this.accountRegistry, siteId, selector, { requireEnabled })
    // H47-2: a snapshot taken before a concurrent removal must not
    // route work onto the removing/removed account.
    if (typeof this.accountLeases?.isRemoved === "function"
      && this.accountLeases.isRemoved(siteId, account.id))
      throw accountRemovedError()
    const state = this.accountState(siteId, account)
    if (requireConnected && state !== "connected")
      throw new Error(`BROWSER_ACCOUNT_NOT_CONNECTED: account ${account.label} is not connected on ${siteId}; connect this account first, then retry`)
    return { ...account, state }
  }
  // Remember one account's discovered ui3 -> ui2 mapping. Bounded by
  // the catalogue row cap the runtime already enforces.
  rememberAccountCatalogue(siteId, accountId, rows) {
    const map = new Map()
    for (const row of rows.values()) {
      const identity = accountModelIdentity(accountId, row, siteId)
      if (identity && map.size < 2000) map.set(identity.id, identity.baseModelId)
    }
    this.accountCatalogues.set(`${siteId}\0${accountId}`, map)
    return map
  }
  /**
   * Translate a presented ui3 selection to the runtime's ui2 base
   * id, verifying it belongs to THIS account's catalogue. A ui2/ui-
   * id is never a selection in account mode; another account's ui3
   * is a mismatch, never a reroute or substitution. An unknown ui3
   * is verified against one fresh discovery on this account's
   * profile (the same discovery a chat turn would need), then
   * refused precisely if absent.
   */
  async resolveBaseModel(siteId, account, modelId, runtime, profile, signal) {
    if (!isAccountModelId(modelId))
      throw new Error("BROWSER_ACCOUNT_IDENTITY_REQUIRED: select the account-scoped ui3 model ID from maxrouter_models for this account; unscoped ui2 ids are migration data only")
    const key = `${siteId}\0${account.id}`
    const cached = this.accountCatalogues.get(key)?.get(modelId)
    if (cached) return cached
    for (const [otherKey, map] of this.accountCatalogues)
      if (otherKey !== key && otherKey.startsWith(`${siteId}\0`) && map.has(modelId))
        throw new Error("BROWSER_ACCOUNT_MODEL_MISMATCH: this model identity belongs to a different account; it is not rerouted and the same-named model here is not substituted")
    if (typeof runtime.models !== "function")
      throw new Error("BROWSER_CATALOGUE_UNAVAILABLE")
    let rows
    try {
      rows = await runtime.models(profile, signal)
    } catch (error) {
      this.recordDiscovery(siteId, error, account.id)
      throw error
    }
    this.recordDiscovery(siteId, null, account.id)
    const base = this.rememberAccountCatalogue(siteId, account.id, rows).get(modelId)
    if (!base) throw new Error("BROWSER_MODEL_UNAVAILABLE")
    return base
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
  // Existing-browser is the default on this surface too
  // (MCP/DSH/local harness; only explicit existingBrowser: false
  // opts into the isolated profile), never silently replaced by a
  // second Chrome window: supported sites route to the
  // already-open tab, the other four and per-account entries fail
  // closed precisely.
  existingBrowserFor(siteId) {
    return existingBrowserEnabled(optionsForSite(siteId))
  }
  siteMapping(site) {
    try {
      const options = optionsForSite(site.id)
      if (existingBrowserEnabled(options)) {
        const mapping = mappingReport(site, selectorMap(site, options.selectors))
        if (!EXISTING_BROWSER_CHAT_SITES.includes(site.id)) {
          const detail = failClosedSiteDetail(site.id, "discovery")
          return { mappingReady: false, existingBrowser: true,
            mapping: { ...mapping, chatReady: false, pickerReady: false,
              missing: ["EXISTING_BROWSER_SITE_UNSUPPORTED"],
              error: "EXISTING_BROWSER_SITE_UNSUPPORTED",
              unsupportedByDesign: true, innerStage: detail.innerStage,
              why: detail.why, nextStep: detail.nextStep } }
        }
        return { mappingReady: true, existingBrowser: true,
          mapping: { ...mapping, chatReady: true, missing: [],
            error: null, existingBrowser: true } }
      }
      const mapping = mappingReport(site, selectorMap(site, options.selectors))
      // Candidate Arena (no custom selector map): no reviewed map
      // exists (chatReady stays false, liveChatVerified false), but
      // the structural driver may attempt discovery/chat and fails
      // closed with zero dispatch unless every locator validates
      // uniquely on the current signed-in page. Gates allow the
      // attempt; the runtime validation decides.
      if (site.id === "arena"
        && !(options.selectors && Object.keys(options.selectors).length))
        return { mappingReady: false, candidateDriver: true,
          mapping: { ...mapping, error: null } }
      // Arena catalogueScope is wired through config/options; a
      // complete map without an explicit scope still cannot mint
      // scoped identities, so readiness stays mapping-required.
      if (site.id === "arena" && mapping.chatReady && !options.catalogueScope)
        return { mappingReady: false,
          mapping: { ...mapping, chatReady: false,
            missing: [...mapping.missing, "catalogueScope"],
            error: "BROWSER_MAPPING_REQUIRED" } }
      const error = mapping.chatReady ? null
        : mapping.missing.length === 1 && /^[A-Z][A-Z0-9_]+$/.test(mapping.missing[0])
          ? mapping.missing[0] : "BROWSER_MAPPING_REQUIRED"
      const detail = error === "BROWSER_MAPPING_REQUIRED"
        ? failClosedSiteDetail(site.id, "discovery", "isolated") : null
      return { mappingReady: mapping.chatReady,
        mapping: { ...mapping, error,
          ...(detail ? { unsupportedByDesign: true,
            innerStage: detail.innerStage, why: detail.why,
            nextStep: detail.nextStep } : {}) } }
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
  toolOptInsFor(siteId, pinnedExistingBrowser = null) {
    try {
      const options = optionsForSite(siteId)
      // Existing-browser returns answer text only; never advertise
      // tools. A dispatching call passes its pinned mode (H57-1):
      // a config flip during discovery must not reshape the rows
      // of the session that actually ran.
      const existingBrowser = typeof pinnedExistingBrowser === "boolean"
        ? pinnedExistingBrowser : existingBrowserEnabled(options)
      return existingBrowser ? [] : options.toolOptIns ?? []
    } catch { return [] }
  }
  listSites() {
    return SITES.map((site) => {
      const { mappingReady, candidateDriver, configError, mapping, existingBrowser } = this.siteMapping(site)
      const toolOptIns = this.toolOptInsFor(site.id)
      if (this.accountRegistry) {
        const accounts = accountsProjection(this.accountRegistry, site.id, {
          stateFor: (account) => this.accountState(site.id, account),
          mapping, toolOptIns, now: this.now(),
          lastDiscoveryErrorFor: (account) => this.lastDiscoveryError(site.id, account.id)
        })
        const active = accounts.find((account) => account.active) ?? accounts[0] ?? null
        return {
          id: site.id, name: site.label,
          // Existing-browser mode is the site's main (unscoped)
          // entry even when a registry exists for isolated
          // accounts: it is configured/mapping-ready exactly as in
          // legacy mode, and only an explicit account selector
          // refuses. Reporting it unconfigured/not-ready here made
          // production MCP/DSH (always registry-backed) claim the
          // wired DeepSeek tab route did not exist.
          connectionConfigured: existingBrowser
            ? mappingReady : accounts.some(
              (account) => account.enabled && account.state === "connected"),
          existingBrowser: existingBrowser === true,
          mappingReady,
          candidateDriver: candidateDriver ? "candidate-structural" : null,
          ...(configError ? { configError } : {}),
          // Site readiness is the active account's readiness; every
          // account's own readiness rides in `accounts`. In
          // existing-browser mode the site entry is unscoped, so
          // its readiness is the site readiness, not an account's.
          readiness: existingBrowser
            ? modelReadiness({
              site: site.id, mapping, now: this.now(), toolOptIns })
            : active?.readiness ?? modelReadiness({
              site: site.id, mapping, now: this.now(), toolOptIns }),
          accounts,
          liveChatVerified: false,
          capabilities: capabilities(),
          lastDiscoveryError: existingBrowser
            ? this.lastDiscoveryError(site.id)
            : active?.lastDiscoveryError ?? null,
          discoveryState: this.discoveryState(site.id, existingBrowser
            ? EXISTING_BROWSER_PROFILE_ID
            : active
              ? profileIdForAccount(this.accountRegistry, site.id, active.accountId)
              : null)
        }
      }
      return {
        id: site.id, name: site.label,
        connectionConfigured: existingBrowser
          ? mappingReady : Object.hasOwn(this.connections, site.id),
        existingBrowser: existingBrowser === true,
        mappingReady, candidateDriver: candidateDriver ? "candidate-structural" : null,
          ...(configError ? { configError } : {}),
        // Per-site readiness (no exact model identity here): tier
        // untested, tool_call reason, map state, one next action.
        readiness: modelReadiness({ site: site.id, mapping, now: this.now(), toolOptIns }),
        liveChatVerified: false,
        // Site-level capability baseline: no exact model identity, so
        // no tested tier is claimed here.
        capabilities: capabilities(),
        lastDiscoveryError: this.lastDiscoveryError(site.id),
        discoveryState: this.discoveryState(site.id,
          this.connections[site.id] ?? null)
      }
    })
  }
  // The cached runtime for one site under its pinned session
  // mode, creating (and pinning) it on first use. A live-config
  // flip against the pin refuses here, before any profile/account
  // resolution or dispatch (H57-1).
  runtimeFor(site, existingBrowser, operation) {
    if (this.runtimes.has(site)) {
      const pinned = this.runtimeModes.get(site)
      if (pinned !== existingBrowser)
        throw sessionModeChangedError(site, operation, pinned, existingBrowser)
      return this.runtimes.get(site)
    }
    const runtime = this.runtimeFactory(site, existingBrowser)
    this.runtimes.set(site, runtime)
    this.runtimeModes.set(site, existingBrowser)
    return runtime
  }
  // Resolve the account (registry mode) or legacy connection for one
  // call. Account mode holds a lease for the whole operation; the
  // caller releases it. Resolution happens before any runtime is
  // created, so a refused selector touches no browser.
  connection(site, selector, operation = "discovery") {
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    siteById(site)
    // One live read per call, pinned against the cached runtime
    // before selector/site/account checks: a flip is the root
    // cause and must not be masked as an account, mapping or
    // login refusal under the wrong session.
    const existingBrowser = this.existingBrowserFor(site)
    if (this.runtimes.has(site)
      && this.runtimeModes.get(site) !== existingBrowser)
      throw sessionModeChangedError(site, operation,
        this.runtimeModes.get(site), existingBrowser)
    if (existingBrowser) {
      // Only an explicit account selector is unsupported. The
      // production MCP/DSH harness always carries a registry, so
      // refusing on registry presence alone broke every
      // existing-browser discovery/chat call there.
      if (selector !== undefined && selector !== null) {
        const detail = failClosedSiteDetail(site, operation)
        throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser mode uses your already-open browser tab and its own session; per-account entries belong to the isolated-profile mode. Set existingBrowser to false for this site to use account profiles"
          + (detail ? `. Note: ${detail.message} Inner stage: ${detail.innerStage}.` : ""))
      }
      if (!EXISTING_BROWSER_CHAT_SITES.includes(site))
        throw failClosedSiteError(site, operation)
      return { runtime: this.runtimeFor(site, existingBrowser, operation),
        profile: EXISTING_BROWSER_PROFILE_ID, account: null, lease: null,
        existingBrowser }
    }
    const account = this.resolveAccount(site, selector)
    const profile = account
      ? profileIdForAccount(this.accountRegistry, site, account.id)
      : this.connections[site]
    if (!profile) throw new Error("BROWSER_LOGIN_REQUIRED")
    const runtime = this.runtimeFor(site, existingBrowser, operation)
    // The runtime work lease makes this call live work for the
    // one-browser gate from resolution until release — including
    // pre-queue account/catalogue resolution — so an account
    // switch, window eviction or idle close cannot close the
    // window under it. The account lease alone was invisible to
    // the runtime gate.
    const workLease = typeof runtime.acquireProfileWork === "function"
      ? runtime.acquireProfileWork(profile) : null
    let accountLease = null
    try {
      accountLease = account ? this.accountLeases.acquire(site, account.id) : null
    } catch (error) {
      workLease?.release()
      throw error
    }
    const lease = (workLease || accountLease) ? Object.freeze({
      release: () => { workLease?.release(); accountLease?.release() }
    }) : null
    return { runtime, profile, account, lease, existingBrowser }
  }
  async run(operation) {
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    if (this.pending >= MAX_HARNESS_CALLS) throw new Error("BROWSER_SESSION_CAPACITY")
    this.pending++
    try { return await operation() } finally { this.pending-- }
  }
  gateError(siteId, gate, operation) {
    const code = gate.mapping.error || "BROWSER_MAPPING_REQUIRED"
    const surface = gate.existingBrowser ? "existing-browser" : "isolated"
    return failClosedSiteError(siteId, operation, surface)
      ?? new Error(code)
  }
  async models(input, signal) {
    fields(input, ["site", "account", ...IDENTITY_FIELDS])
    const keyFor = identityKeyFactory(input)
    signal?.throwIfAborted()
    // No selectable models on any host while the chat map is
    // missing: refuse precisely before a runtime/browser exists,
    // whatever a catalogue-only picker (G4F modelSelect) could read.
    const gate = this.siteMapping(siteById(input.site))
    if (!gate.mappingReady && !gate.candidateDriver) {
      const error = this.gateError(input.site, gate, "discovery")
      this.recordDiscovery(input.site, error)
      throw error
    }
    return this.run(async () => {
      let connection
      try {
        connection = this.connection(input.site, input.account, "discovery")
      } catch (error) {
        // A pre-runtime refusal (mode pin H57-1, account, login)
        // is the last discovery outcome too, like the gate above.
        this.recordDiscovery(input.site, error)
        throw error
      }
      const { runtime, profile, account, lease, existingBrowser } = connection
      try {
      let models
      try {
        models = await runtime.models(profile, signal)
      } catch (error) {
        this.recordDiscovery(input.site, error, account?.id ?? null)
        throw error
      }
      signal?.throwIfAborted()
      this.recordDiscovery(input.site, null, account?.id ?? null)
      if (account) this.rememberAccountCatalogue(input.site, account.id, models)
      // Pinned session mode (H57-1), never a live re-read after
      // the discovery await: rows describe the session that ran.
      const toolOptIns = this.toolOptInsFor(input.site, existingBrowser)
      return {
        site: input.site,
        ...(account ? { account: this.accountView(account) } : {}),
        // Only id/name leave the harness, plus the verified scoped
        // identity (below), validated tested flags and a live config
        // owner tool opt-in. Runtime-supplied capability/tested/
        // opt-in claims are never passed through.
        models: [...models.values()].flatMap((entry) => {
          // Website-controlled display name: one bounded line, no
          // control/bidi forgery; a nameless row is dropped, never
          // listed with an invented or non-string name.
          const name = typeof entry?.name === "string"
            ? boundedDisplayText(entry.name
              .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
              .replace(/\s+/g, " ").trim(), 200).trim()
            : ""
          // Exact site label only: raw internal hash names, a
          // trailing hash token and a capability suffix from any
          // host face (either order) are never display names.
          const cleanName = stripCapabilitySuffix(
            name.replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim())
            .replace(/\sui[23]?-[0-9a-f]{32}$/i, "").trim()
          if (!cleanName || /^ui[23]?-[0-9a-f]{32}$/i.test(cleanName)) return []
          // Account mode advertises only ui3 identities minted from
          // this account's own catalogue rows; a row without a
          // verifiable scope is dropped, never listed unscoped.
          let id = entry?.id, baseModelId = null, identity = null
          if (account) {
            identity = accountModelIdentity(account.id, entry, input.site)
            if (!identity) return []
            id = identity.id
            baseModelId = identity.baseModelId
          } else {
            // Verified scoped identity propagation (Arena section/
            // model kind for DSH/MCP labels): recompute from the
            // row scope and require the advertised id to match.
            // A scopeless/mismatched row keeps listing by id/name
            // only, with no identity and no Arena tool claim.
            const scope = entry?.identity ?? entry?.scope ?? null
            const value = scope?.value ?? entry?.value
            if (value !== undefined) {
              try {
                const scoped = createModelIdentity({
                  site: scope?.site ?? input.site, mode: scope?.mode,
                  modality: scope?.modality, provider: scope?.provider,
                  value, name: entry?.fullName ?? entry?.name, kind: entry?.kind
                })
                if (scoped.site === input.site
                    && (classifyModelId(id) !== "scoped-v2" || id === scoped.id))
                  identity = scoped
              } catch { identity = null }
            }
          }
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
          // Arena tool claims need a named Chat+Text/Code identity;
          // other sections/router labels (or no verified identity)
          // are capped below L4 and get no owner opt-in.
          const toolEligible = input.site !== "arena"
            || (identity !== null && arenaToolClaimEligible(identity))
          // Auth-blind listing (DSH catalogue): a single-auth claim
          // never surfaces, but proof in BOTH auth states for this
          // exact identity is sound whichever session is current
          // (combinedClaimFlags), and a recorded marker failure in
          // either state blocks an opt-in. Exact-auth listing keeps
          // its own claim; row flags are the last resort.
          const combined = !keyFor && identity
            ? combinedClaimFlags(this.claimStore.list(), {
                site: input.site, model: id,
                mode: identity.mode ?? undefined,
                modality: identity.modality ?? undefined,
                provider: identity.provider ?? undefined
              }, { now: this.now() })
            : null
          // Existing-browser rows return answer text only from the
          // user's own tab session: a stored L4 claim proven on the
          // isolated profile never advertises tool_call here (the
          // owner opt-in is already suppressed for this surface).
          const tested = capToolClaimFlags(
            keyFor ? this.testedFor(keyFor(id))
              : combined && (combined.level >= 0 || combined.failed)
                ? combined : flags,
            toolEligible && !existingBrowser)
          // Owner tool opt-in (model-tests.mjs): forwarded only from
          // this site's validated config for this exact scoped
          // identity, never from the catalogue row, and never over
          // L4 proof or a recorded marker failure — mirroring
          // provider.modelRecords so DSH labels it exactly like the
          // OpenCode faces ("tools untested, owner enabled").
          // Owner opt-in names one exact identity; in account mode
          // that is the ui3 id, so a legacy ui2 opt-in never carries
          // across accounts and a ui3 opt-in never enables another
          // account (or the unscoped entry).
          const optIn = !toolEligible || tested.toolCallClaim === true
              || tested.failed === true
            ? null : activeToolOptIn(toolOptIns, id, this.now())
          return [{ id, name: cleanName,
            // Explicit on every row (never omitted for a host to
            // default true): false unless validated L4+ flags or
            // the labelled live owner opt-in below. A runtime row
            // claiming tool_call:true proves nothing here.
            tool_call: tested.toolCallClaim === true || optIn !== null,
            tested, modelTestFlags: tested,
            ...(identity ? { identity: {
              site: identity.site, mode: identity.mode,
              modality: identity.modality, provider: identity.provider,
              kind: identity.kind,
              ...(account ? { accountId: account.id } : {})
            } } : {}),
            ...(baseModelId ? { baseModelId } : {}),
            ...(legacyId ? { legacyId } : {}),
            ...(optIn ? { toolOptIn: { ...optIn } } : {}) }]
        }),
        capabilities: capabilities(),
        lastDiscoveryError: null
      }
      } finally { lease?.release() }
    })
  }
  async chat(input, signal) {
    fields(input, ["site", "account", "model", "messages", "conversationId", "agent", "tools", "toolChoice", "parallelToolCalls", "metadata"])
    // Host metadata carries routing hints only (Arena section/intent/
    // explicit owner choice); the runtime validates every hint value
    // and fails closed on unknown ones. Shape is bounded here so a
    // malformed blob never reaches the dispatch boundary.
    if (input.metadata !== undefined
      && (!plainObject(input.metadata)
        || JSON.stringify(input.metadata).length > 4096))
      throw new Error("INVALID_MESSAGES")
    // Unsupported-by-design precedes login and request-shape checks:
    // a malformed turn on a fail-closed site still names that stop.
    const gate = this.siteMapping(siteById(input.site))
    if (!gate.mappingReady && !gate.candidateDriver)
      throw this.gateError(input.site, gate, "chat")
    if (!validConversationKey(input.conversationId)) throw new Error("BROWSER_INVALID_CONVERSATION")
    const agent = agentScope(input.agent)
    signal?.throwIfAborted()
    return this.run(async () => {
      const { runtime, profile, account, lease } =
        this.connection(input.site, input.account, "chat")
      try {
      // Account mode: the presented ui3 selection is verified
      // against this account's catalogue and translated to the
      // runtime's ui2 base before dispatch; conversation identity
      // stays inside this account's profile pool/checkpoints.
      const model = account
        ? await this.resolveBaseModel(
            input.site, account, input.model, runtime, profile, signal)
        : input.model
      // Tool schemas/choice are validated by the shared bridge layer in the
      // runtime (normalizeToolRequest); the harness only forwards them under
      // the host contract names. Calls stay sequential regardless of
      // parallelToolCalls: one marker envelope per turn, host executes.
      let result
      try {
        result = await runtime.chatTurn(profile, {
          model, messages: input.messages,
          ...(input.tools === undefined ? {} : { tools: input.tools }),
          ...(input.toolChoice === undefined ? {} : { tool_choice: input.toolChoice }),
          ...(input.parallelToolCalls === undefined ? {} : { parallel_tool_calls: input.parallelToolCalls }),
          ...(input.metadata === undefined ? {} : { metadata: input.metadata })
        }, signal, { key: input.conversationId, agent })
      } catch (error) {
        // H75-7 harness face: a refusal error crosses to the host
        // with only the coded guard allowlist, exactly like the
        // provider/MCP faces. The raw decision carries a repair
        // prompt, call hash and free-text notes; strip them even
        // if a runtime face emitted them unsanitized.
        if (error && typeof error === "object") {
          const guard = sanitizedGuardState(error)
          try {
            if (guard) {
              error.guardDecision = guard.guardDecision
              error.guardEscalations = guard.guardEscalations
            } else {
              delete error.guardDecision
              delete error.guardEscalations
            }
          } catch { /* frozen error: coded fields already absent or runtime-sanitized */ }
        }
        throw error
      }
      if (!plainObject(result)) return result
      // Honesty fields are harness-owned: a runtime result cannot
      // upgrade the bridge to native or claim a tested tier (chat
      // carries no auth identity, so tested stays at baseline).
      // Arena routing and guard state cross only in their
      // sanitized coded shapes (H75-7): never the raw repair
      // prompt, call hash or free-text notes.
      const { arenaRouting: _rawRouting,
        guardDecision: _rawGuard, guardEscalations: _rawEscalations,
        ...rest } = result
      const guard = sanitizedGuardState(result)
      const arena = sanitizedArenaRouting(result)
      // A tool call whose own routing record says dispatch was not
      // allowed (or only a fixture switch landed) is a forged live
      // claim: fail closed with the routing code, never hand the
      // host a call to execute.
      if (result.toolCall && arena?.arenaRouting
          && (arena.arenaRouting.dispatchAllowed !== true
            || arena.arenaRouting.sectionSwitch?.fixture === true)) {
        const error = new Error(arena.arenaRouting.code
          || "ARENA_SECTION_UNMAPPED")
        error.arenaRouting = arena.arenaRouting
        throw error
      }
      return { ...rest, ...(arena ?? {}),
        ...(guard ? { guardDecision: guard.guardDecision,
          guardEscalations: guard.guardEscalations } : {}),
        ...(account ? { account: this.accountView(account) } : {}),
        toolBridge: { ...TOOL_BRIDGE }, capabilities: capabilities() }
      } finally { lease?.release() }
    })
  }
  modelTestResult({ key, claim, status, code, dispatched, results, extra = {}, account = null }) {
    const tested = modelTestCapabilityFlags(claim, { now: this.now() })
    return {
      site: key.site, key: { ...key }, keyId: claim.keyId,
      ...(account ? { account: this.accountView(account) } : {}),
      status, code, dispatched, results,
      claim: claimSummary(claim, { now: this.now() }),
      tested, capabilities: capabilities(tested),
      lastDiscoveryError: this.lastDiscoveryError(key.site, account?.id ?? null),
      ...extra
    }
  }
  // Probe wrapper for account mode: the claim key carries the ui3
  // identity (per-account claim), while the probe/runtime select by
  // the ui2 base. Listed/selected base ids translate back to ui3 so
  // tier evidence compares against the exact presented identity.
  accountProbe(probe, siteId, account, ui3, base) {
    if (!probe || typeof probe !== "object") return probe
    const reverse = new Map([[base, ui3]])
    for (const [id, baseId] of this.accountCatalogues.get(`${siteId}\0${account.id}`) ?? [])
      reverse.set(baseId, id)
    const key = (value) => ({ ...value, model: base })
    const wrapped = { ...probe }
    if (typeof probe.listModels === "function")
      wrapped.listModels = async (value) => {
        const listing = await probe.listModels(key(value))
        if (plainObject(listing) && Array.isArray(listing.models))
          return { ...listing, models: listing.models.map((row) =>
            plainObject(row) && reverse.has(row.model)
              ? { ...row, model: reverse.get(row.model) } : row) }
        return listing
      }
    if (typeof probe.selectModel === "function")
      wrapped.selectModel = async (value) => {
        const selection = await probe.selectModel(key(value))
        return plainObject(selection) && reverse.has(selection.selectedModel)
          ? { ...selection, selectedModel: reverse.get(selection.selectedModel) }
          : selection
      }
    for (const method of ["sendTurn", "sendToolResult", "runCodingLoop"])
      if (typeof probe[method] === "function")
        wrapped[method] = (request) => probe[method](
          plainObject(request) && plainObject(request.key)
            ? { ...request, key: key(request.key) } : request)
    return wrapped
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
    fields(input, ["site", "account", "model", ...IDENTITY_FIELDS, "upTo", "level"])
    // Account mode claims bind to the ui3 identity; a ui2 selection
    // is refused before any claim is read or created. Existing-
    // browser mode is unscoped (ui2) even with a registry present;
    // an explicit account selector there refuses in connection().
    if (this.accountRegistry && !isAccountModelId(input.model)
      && !(input.account == null && this.existingBrowserFor(input.site)))
      throw new Error("BROWSER_ACCOUNT_IDENTITY_REQUIRED: select the account-scoped ui3 model ID from maxrouter_models for this account; unscoped ui2 ids are migration data only")
    if (input.upTo !== undefined && input.level !== undefined)
      throw new Error("MODEL_TEST_OPTION_INVALID: pass upTo or level, not both")
    const level = input.level
    const upTo = level === undefined ? (input.upTo ?? 1) : level
    if (!Number.isInteger(upTo) || upTo < 0 || upTo > 5)
      throw new Error("MODEL_TEST_OPTION_INVALID: tier out of bounds")
    // L0/L1 must never claim listed/selectable while the chat map is
    // missing, even if a picker could be read catalogue-only. The
    // fail-closed gate is computed before claim-key validation so a
    // malformed identity (e.g. G4F without its provider dimension)
    // cannot mask unsupported-by-design as MODEL_TEST_KEY_INVALID.
    const gate = this.siteMapping(siteById(input.site))
    const gateBlocked = !gate.mappingReady && !gate.candidateDriver
    let key, claim
    try {
      key = normalizeClaimKey({
        site: input.site, model: input.model, auth: input.auth,
        mode: input.mode, modality: input.modality, provider: input.provider
      })
      claim = this.claimStore.get(key)
        ?? createClaim(key, { now: this.now() })
    } catch (error) {
      if (gateBlocked) {
        const gateError = this.gateError(input.site, gate, "discovery")
        this.recordDiscovery(input.site, gateError)
        throw gateError
      }
      throw error
    }
    signal?.throwIfAborted()
    if (gateBlocked) {
      const error = this.gateError(input.site, gate, "discovery")
      const code = error.code
        ?? String(error.message).split(":", 1)[0]
      this.recordDiscovery(input.site, error)
      return this.modelTestResult({
        key, claim, status: "blocked", code, dispatched: false,
        extra: error.innerStage ? { innerStage: error.innerStage,
          nextStep: error.nextStep, detail: error.message } : {},
        results: [{ level: 0, tierId: MODEL_TEST_TIERS[0].id,
          status: "blocked", code, dispatched: false, evidence: null }]
      })
    }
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
        const { runtime, profile, account, lease } =
          this.connection(input.site, input.account)
        try {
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
          dispatched: false, results: [], account,
          extra: {
            missingProbeMethods,
            ...(causeCode ? { causeCode } : {})
          }
        })
        // Verify/translate the ui3 selection only once a probe can
        // actually run, so a blocked test opens no browser.
        const effectiveProbe = account
          ? this.accountProbe(probe, input.site, account, key.model,
              await this.resolveBaseModel(
                input.site, account, key.model, runtime, profile, signal))
          : probe
        const outcome = level === undefined
          ? await runModelTestProtocol({ claim, probe: effectiveProbe, upTo, now: this.now() })
          : await (async () => {
              const result = await runModelTestTier({
                claim, level, probe: effectiveProbe, now: this.now()
              })
              return { claim: result.claim, results: [result] }
            })()
        this.claimStore.put(outcome.claim)
        // Durable reseed: persist the merged claim list to the shared
        // file so the proof (or recorded marker failure) survives
        // restart and reaches the other shipped host. A persist
        // failure never fakes durability: the result names it with a
        // precise code and the claim stays in memory only.
        let claimPersistence = { persisted: false, code: "MODEL_TEST_CLAIMS_NOT_CONFIGURED" }
        if (this.modelTestClaimsFile) {
          try {
            const merged = await persistModelTestClaims(
              this.claimStore.list(), this.modelTestClaimsFile,
              { now: this.now() })
            for (const claim of merged) this.claimStore.put(claim)
            claimPersistence = { persisted: true }
          } catch (error) {
            const code = String(error?.message || "").split(":", 1)[0]
            claimPersistence = { persisted: false,
              code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code)
                ? code : "MODEL_TEST_CLAIMS_UNAVAILABLE" }
          }
        }
        // L0 is a discovery read: its outcome updates lastDiscoveryError.
        const listed = outcome.results.find((result) => result.level === 0)
        if (listed) {
          if (listed.status === "pass")
            this.recordDiscovery(input.site, null, account?.id ?? null)
          else if (listed.code)
            this.recordDiscovery(input.site, new Error(listed.code), account?.id ?? null)
        }
        signal?.throwIfAborted()
        const results = outcome.results.map((result) => ({
          level: result.level, tierId: MODEL_TEST_TIERS[result.level].id,
          status: result.status, code: result.code,
          dispatched: result.dispatched, evidence: result.evidence
        }))
        const last = results.at(-1)
        return this.modelTestResult({
          key, claim: outcome.claim, account,
          status: last?.status ?? "blocked", code: last?.code ?? null,
          dispatched: results.some((result) => result.dispatched),
          results, extra: { claimPersistence }
        })
        } finally { lease?.release() }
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
    fields(input, ["site", "account", "conversationId", "agent", "model", ...IDENTITY_FIELDS])
    siteById(input.site)
    if (this.closed) throw new Error("BROWSER_RUNTIME_CLOSED")
    const existingBrowser = this.existingBrowserFor(input.site)
    if (existingBrowser
      && input.account !== undefined && input.account !== null)
      throw new Error("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED: existing-browser mode uses your already-open browser tab and its own session; per-account entries belong to the isolated-profile mode")
    if (existingBrowser
      && !EXISTING_BROWSER_CHAT_SITES.includes(input.site))
      throw failClosedSiteError(input.site, "discovery")
    // Status is a read view: a disabled/not-connected account still
    // reports its readiness and exact next step instead of throwing.
    const account = existingBrowser ? null
      : this.resolveAccount(input.site, input.account,
        { requireEnabled: false, requireConnected: false })
    const profile = existingBrowser ? EXISTING_BROWSER_PROFILE_ID
      : account
        ? profileIdForAccount(this.accountRegistry, input.site, account.id)
        : this.connections[input.site]
    if (!profile) throw new Error("BROWSER_LOGIN_REQUIRED")
    if (account && input.model !== undefined && !isAccountModelId(input.model))
      throw new Error("BROWSER_ACCOUNT_IDENTITY_REQUIRED: select the account-scoped ui3 model ID from maxrouter_models for this account; unscoped ui2 ids are migration data only")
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
      // Same existing-browser cap as models(): status must not
      // advertise tool_call from a stored isolated-profile claim.
      tested = capToolClaimFlags(this.testedFor(identityKey),
        !existingBrowser)
    }
    signal?.throwIfAborted()
    return this.run(async () => {
      const runtime = this.runtimes.get(input.site)
      const store = existingBrowser ? { list: async () => [], load: async () => null }
        : this.checkpointStore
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
              || checkpoint.phase === "paused-login"
              || checkpoint.phase === "paused-terms",
            resumable: checkpoint.resumable,
            checkpointId: checkpoint.checkpointId,
            phase: checkpoint.phase
          }
        : null
      const site = this.listSites().find((entry) => entry.id === input.site)
      const { mapping } = this.siteMapping(siteById(input.site))
      const identity = identityKey ? { model: identityKey.model, auth: identityKey.auth,
        mode: identityKey.mode, modality: identityKey.modality,
        provider: identityKey.provider } : {}
      return {
        site: input.site,
        connectionConfigured: account ? account.state === "connected" : true,
        attributed,
        ...(account ? { account: this.accountView(account),
          accounts: site.accounts } : {}),
        mappingReady: site.mappingReady,
        existingBrowser,
        candidateDriver: site.candidateDriver ?? null,
        ...(site.configError ? { configError: site.configError } : {}),
        // Per-model readiness: exact tier/tool_call reason/next action
        // when model+auth identity was supplied, identity-required
        // (no claim made) otherwise. Map state always named. In
        // account mode the selected account's state/label/next step
        // outrank tier and map state (doctor.accountReadiness).
        readiness: account
          ? accountReadiness({
              site: input.site, account: { ...account, state: account.state },
              mapping, tested, now: this.now(),
              toolOptIns: this.toolOptInsFor(input.site), ...identity
            })
          : modelReadiness({
              site: input.site, mapping, tested, now: this.now(),
              toolOptIns: this.toolOptInsFor(input.site), ...identity
            }),
        liveChatVerified: false,
        capabilities: capabilities(tested), tested,
        toolBridge: { ...TOOL_BRIDGE },
        lastDiscoveryError: this.lastDiscoveryError(input.site, account?.id ?? null),
        discoveryState: this.discoveryState(input.site, profile),
        checkpoint, stall, checkpoints
      }
    })
  }
  async closeConversation(input, signal) {
    fields(input, ["site", "account", "conversationId", "agent"])
    if (!validConversationKey(input.conversationId)) throw new Error("BROWSER_INVALID_CONVERSATION")
    const agent = agentScope(input.agent)
    signal?.throwIfAborted()
    return this.run(async () => {
      const { runtime, profile, account, lease } =
        this.connection(input.site, input.account)
      try {
        return { closed: await runtime.closeConversation(profile, input.conversationId, agent, signal),
          ...(account ? { account: this.accountView(account) } : {}),
          message: runtime.reuseConnectedTab ? "Local conversation closed; the connected website tab stays open. Website history is not deleted." : "Only the local tab is closed; website history is not deleted." }
      } finally { lease?.release() }
    })
  }
  /**
   * Account management (MCP maxrouter_accounts): list/add/rename/
   * enable/disable/set-active/remove/connect over the durable
   * registry, with strict per-action fields. Mutations update this
   * harness's registry snapshot immediately, so the running host
   * routes the new account without a restart; connect returns the
   * exact CLI/host next step instead of launching an interactive
   * sign-in (or accepting a cookie) through MCP.
   */
  async accounts(input, signal) {
    fields(input, ["action", "site", "account", "label", "enabled",
      "confirm", "profileDisposition", "method"])
    throwIfAccountOperationAborted(signal, "accounts-entry")
    if (!this.accountManagement)
      throw new Error("ACCOUNT_REGISTRY_UNAVAILABLE: account management needs the durable registry store; use the maxrouter accounts CLI or restart through the MCP entry")
    const action = input.action
    const actions = ["list", "add", "rename", "enable", "disable",
      "set-active", "remove", "connect"]
    if (!actions.includes(action)) throw new Error("INVALID_MESSAGES")
    const allowed = {
      list: ["action", "site"],
      add: ["action", "site", "label", "enabled"],
      rename: ["action", "site", "account", "label"],
      enable: ["action", "site", "account"],
      disable: ["action", "site", "account"],
      "set-active": ["action", "site", "account"],
      remove: ["action", "site", "account", "confirm", "profileDisposition"],
      connect: ["action", "site", "account", "method"]
    }[action]
    if (Object.keys(input).some((key) => !allowed.includes(key)))
      throw new Error("INVALID_MESSAGES")
    if (action !== "list" && input.site === undefined)
      throw new Error("INVALID_MESSAGES")
    if (input.site !== undefined) siteById(input.site)
    const needsAccount = !["list", "add"].includes(action)
    if (needsAccount && (typeof input.account !== "string"
      || !validProfileId(input.account)))
      throw new Error("BROWSER_ACCOUNT_INVALID: account must be the stable account ID from maxrouter_accounts list, never a label, slot, email or profile reference")
    if (action === "add" && input.enabled !== undefined
      && typeof input.enabled !== "boolean")
      throw new Error("INVALID_MESSAGES")
    if (action === "rename" && typeof input.label !== "string")
      throw new Error("INVALID_MESSAGES")
    if (action === "connect" && input.method !== undefined
      && !ACCOUNT_CONNECT_METHODS.includes(input.method))
      throw new Error("INVALID_MESSAGES")
    return this.run(() => {
      // Serialize on accountsTail (see constructor): a list/connect
      // snapshot read before a concurrent mutation must never be
      // assigned after that mutation's newer snapshot.
      const operation = this.accountsTail.catch(() => {}).then(async () => {
      // H48-1/H51-6: liveness guard threaded through every account
      // action (not only remove). Cancelled or disposed while
      // queued here, while the legacy merge/durable-work scan
      // waits, or while the registry lock is held must refuse
      // before the mutation commits and report exactly that, never
      // execute and report success. run() only checked `closed`
      // before queueing, so a dispose during the queue wait used
      // to let every mutation except remove run to success.
      const assertLive = (stage) => {
        if (this.closed) {
          const error = new Error("BROWSER_RUNTIME_CLOSED: this "
            + "MaxRouter harness was disposed before the account "
            + "change committed; that change was not applied")
          error.code = "BROWSER_RUNTIME_CLOSED"
          error.innerStage = `${stage}-disposed`
          error.nextStep = "restart or re-register the MaxRouter "
            + "host, list the accounts to see the current state, "
            + "then send a new deliberate request if you still "
            + "want this change; the disposed change was not "
            + "applied and a disposed harness never resurrects"
          throw error
        }
        throwIfAccountOperationAborted(signal, stage)
      }
      assertLive("accounts-queue")
      const generation = ++this.accountRegistryGeneration
      const management = this.accountManagement
      const live = { signal, guard: assertLive }
      let result
      switch (action) {
        case "list":
          result = await management.list(input.site ?? null, live); break
        case "add": result = await management.add(input.site, {
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...live
        }); break
        case "rename":
          result = await management.rename(
            input.site, input.account, input.label, live); break
        case "enable":
          result = await management.setEnabled(
            input.site, input.account, true, live); break
        case "disable":
          result = await management.setEnabled(
            input.site, input.account, false, live); break
        case "set-active":
          result = await management.setActive(
            input.site, input.account, live); break
        case "remove": {
          result = await management.remove(input.site, input.account, {
            confirm: input.confirm,
            profileDisposition: input.profileDisposition,
            ...live
          })
          this.accountCatalogues.delete(`${input.site}\0${input.account}`)
          this.discoveryErrors.delete(this.discoveryKey(input.site, input.account))
          break
        }
        case "connect":
          result = await management.connectNextStep(
            input.site, input.account, input.method ?? "browser",
            live); break
      }
      // Generation guard: only the newest executed operation may
      // replace the host snapshot. A stale snapshot (older
      // generation) is reported to its caller but never assigned,
      // so it cannot resurrect a removed/disabled account.
      if (result?.registry
        && generation === this.accountRegistryGeneration)
        this.accountRegistry = result.registry
      const { registry: _registry, ...publicResult } = result
      return { action, ...publicResult }
      })
      this.accountsTail = operation
      return operation
    })
  }
  dispose() {
    if (this.disposing) return this.disposing
    this.closed = true
    this.disposing = (async () => {
      await Promise.allSettled([...this.runtimes.values()].map((runtime) => runtime.dispose()))
      this.runtimes.clear()
      this.runtimeModes.clear()
    })()
    return this.disposing
  }
}

/**
 * Production harness with the multi-account registry wired in: the
 * legacy connections map migrates into the durable registry in place
 * (Account 1, same isolated profile), every call resolves its account
 * explicitly (omitted = active), and model IDs are account-scoped
 * ui3-. Shared by the MCP entry and the DSH adapter so both hosts see
 * the same accounts, routes and identities. A corrupt registry
 * refuses precisely and is never overwritten. Account management
 * (maxrouter_accounts / CLI) mutates the durable registry; changes
 * made through this harness apply immediately, changes made by
 * another process are picked up on host restart/reload.
 *
 * Model-test claims reseed from the shared durable claim file
 * (model-test-claims.json in the config directory) unless the caller
 * pins modelTestClaimsFile (null disables durability): an L4 proof
 * or recorded marker failure earned through MCP survives restart
 * and is visible to DSH, and vice versa. A corrupt claim file
 * refuses precisely and is never overwritten.
 */
export async function createAccountBrowserHarness(options = {}) {
  const connections = options.connections ?? readHarnessConnections()
  const { registry, leases, store } = await loadAccountRegistry({
    connections,
    ...(options.accountRegistryStore
      ? { store: options.accountRegistryStore } : {})
  })
  const { accountRegistryStore: _store, ...rest } = options
  return new BrowserHarness({
    modelTestClaimsFile: modelTestClaimsFile(),
    ...rest, connections, accountRegistry: registry, accountLeases: leases,
    accountStore: store
  })
}
