import type { Context } from "@deepseek-ai/cordis"
import Schema from "@deepseek-ai/schemastery"
import { LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm"
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, ResolvedRetryPolicy, StreamChunk } from "@deepseek-ai/dsh-llm"
import { createAccountBrowserHarness } from "maxrouter/harness"
import type { BrowserHarness, HarnessChat, HarnessResult } from "maxrouter/harness"
import { abortedChatError, accountForProvider, awaitWithAbort, browserChatRequest, createDiscoveryCoalescer, dispatchStateOf, failureDescriptor, listedModelInfos, modelGateError, providerName, providerRoute, resultChunks, resolvedModelFromCatalog, sanitizedAbortReason, sanitizedFailureCause, toolUseDecision, unsupportedControls, unsupportedControlsMessage, validateProviderRoutes } from "./bridge.ts"
import type { CatalogEntry, MaxRouterSite, ToolUseDecision } from "./bridge.ts"

export interface Config { providers: string[] }

export const Config: Schema<Config> = Schema.object({
  providers: Schema.array(Schema.string()).default([
    "maxrouter-duckai",
    "maxrouter-g4f",
    "maxrouter-askai",
    "maxrouter-t3-chat",
    "maxrouter-gemma",
    "maxrouter-infinall",
    "maxrouter-arena",
    "maxrouter-deepseek",
  ]),
})

export const name = "maxrouter-browser-llm"
export const inject = ["llm"]

function failureOf(error: unknown, lastDiscoveryError?: unknown): LlmError {
  // Pure descriptor in bridge.ts: explicit MAXROUTER_ code, stall/checkpoint
  // resumable guidance, durable checkpoint id when tagged resumable, and
  // the recorded lastDiscoveryError for list/resolve discovery failures.
  // Nothing here retries, resends an uncertain turn, or switches model.
  const { code, message } = failureDescriptor(error, lastDiscoveryError)
  // Cause is a coded stub only: a host logging cause chains must never
  // record raw runtime/Playwright error text (URLs, paths, selectors).
  return LlmError.fromFailure({ code, message }, { cause: sanitizedFailureCause(error, lastDiscoveryError) })
}

interface AccountEntry {
  accountId: string
  label?: string
  slot?: number
  enabled?: boolean
  active?: boolean
  state?: string
  displayName?: string
}

interface RouteContext {
  site: MaxRouterSite
  /** Explicit route account, or the resolved slot-1 account in registry mode. */
  accountId: string | null
  account: AccountEntry | null
  /** Coded gate refusal, or null when discovery/chat may proceed. */
  gate: string | null
}

// Positive tool evidence is cached only briefly and never past the
// evidence expiry, so a burst of tool turns does not rediscover
// between steps (no catalogue-tab churn mid-task), while a denial is
// never cached. The window is deliberately short (60s, not minutes):
// it is also the longest a revoked owner opt-in or a newly recorded
// marker failure can stay invisible to the gate, because revocation
// has no push signal into this adapter — the next gate check after
// the window re-reads the catalogue and sees it.
const TOOL_EVIDENCE_CACHE_MS = 60_000

type HarnessLike = Pick<BrowserHarness,
  "listSites" | "models" | "chat" | "lastDiscoveryError" | "dispose"> & {
  recordDiscovery?: (site: string, error: unknown, accountId?: string | null) => unknown
}

export class MaxRouterBrowserAdapter extends LlmAdapter {
  // Concurrent list/resolve for one site+account shares a single
  // browser discovery; a failure is shared once, never retried/cached.
  private readonly coalesceDiscovery = createDiscoveryCoalescer()
  // Gate diagnostics already logged, per provider+code: enumerating
  // the eight routes must not log-storm the six gated sites.
  private readonly gateDiagnostics = new Set<string>()
  private readonly toolEvidence = new Map<string, { decision: ToolUseDecision; until: number }>()
  private resolvedHarness: HarnessLike | null = null
  private harnessPromise: Promise<HarnessLike> | null = null
  // Terminal once dispose() starts: a disposed adapter must never
  // resurrect its harness (or construct a fresh one) on a later
  // list/resolve/stream call. dispose() itself is idempotent.
  private disposed = false
  private disposePromise: Promise<void> | null = null

  constructor(
    // Lazy by default: constructing the adapter must not start (or
    // reject) registry loading before any route is actually used.
    private readonly harnessSource:
      HarnessLike | Promise<HarnessLike> | null = null,
  ) { super() }

  private assertNotDisposed(): void {
    // Same coded refusal the harness/runtime use after close,
    // surfaced through failureOf as MAXROUTER_BROWSER_RUNTIME_CLOSED
    // with restart guidance; nothing is sent or substituted.
    if (this.disposed) throw failureOf(new Error("BROWSER_RUNTIME_CLOSED"))
  }

  private async harness(): Promise<HarnessLike> {
    this.assertNotDisposed()
    return this.loadHarness()
  }

  private async loadHarness(): Promise<HarnessLike> {
    if (this.resolvedHarness) return this.resolvedHarness
    // A load failure is never cached: the next call retries the load
    // instead of replaying one transient failure forever.
    this.harnessPromise ??= Promise.resolve(
      this.harnessSource ?? createAccountBrowserHarness())
      .then((harness) => { this.resolvedHarness = harness; return harness })
      .catch((error) => { this.harnessPromise = null; throw error })
    return this.harnessPromise
  }

  private lastDiscoveryError(
    harness: HarnessLike, site: MaxRouterSite, accountId: string | null,
  ): unknown {
    try { return harness.lastDiscoveryError(site, accountId) } catch { return null }
  }

  // Record a discovery failure the harness did not record itself (gate
  // refusal, empty catalogue) so lastDiscoveryError is shown in site
  // status too, not only in this call's error/log line. Best-effort:
  // recording must never mask the precise coded failure.
  private noteDiscoveryError(
    harness: HarnessLike, site: MaxRouterSite, error: unknown,
    accountId: string | null,
  ): void {
    try { harness.recordDiscovery?.(site, error, accountId) } catch {}
  }

  /**
   * Resolve a provider route against the harness account registry:
   * an explicit per-account route selects exactly that account
   * (unknown/disabled/not-connected fail precisely, never substituted);
   * an unsuffixed route names slot 1 exactly in registry mode —
   * missing or disabled slot 1 fails precisely and never falls back
   * to the active account — so conversation identity and ui3 models
   * are bound to slot 1; a legacy harness without a registry keeps
   * the shipped single-connection behaviour and identity.
   */
  private routeContext(harness: HarnessLike, provider: string): RouteContext {
    const route = providerRoute(provider)
    const status = harness.listSites().find((item) => item.id === route.site) as
      { mappingReady: boolean; candidateDriver?: string | null; connectionConfigured: boolean; existingBrowser?: boolean; accounts?: AccountEntry[] } | undefined
    // Existing-browser mode uses the already-open tab's own session:
    // the unsuffixed route is unscoped there even when a registry
    // (the production harness shape) exists, and a per-account
    // route refuses precisely instead of substituting the tab
    // session for that account.
    if (status?.existingBrowser === true) {
      if (route.accountId)
        return { site: route.site, accountId: route.accountId,
          account: null, gate: "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED" }
      return { site: route.site, accountId: null, account: null,
        gate: modelGateError({ ...status, siteId: route.site }) }
    }
    const accounts = Array.isArray(status?.accounts) ? status.accounts : null
    if (route.accountId && !accounts)
      return { site: route.site, accountId: route.accountId, account: null,
        gate: "BROWSER_ACCOUNT_NOT_FOUND" }
    const account = accounts
      ? route.accountId
        ? accounts.find((entry) => entry.accountId === route.accountId) ?? null
        // Unsuffixed route = slot 1 exactly, never the active
        // account (mirrors resolveProviderRoute in host-accounts).
        : accounts.find((entry) => entry.slot === 1) ?? null
      : null
    if (accounts && !account)
      return { site: route.site, accountId: route.accountId, account: null,
        gate: "BROWSER_ACCOUNT_NOT_FOUND" }
    if (account && account.enabled === false)
      return { site: route.site, accountId: account.accountId, account,
        gate: "BROWSER_ACCOUNT_DISABLED" }
    const gate = modelGateError(status && {
      siteId: route.site,
      existingBrowser: false,
      mappingReady: status.mappingReady,
      candidateDriver: status.candidateDriver ?? null,
      connectionConfigured: account
        ? account.state === "connected"
        : accounts ? false : status.connectionConfigured,
    })
    return {
      site: route.site,
      accountId: account?.accountId ?? route.accountId,
      account,
      gate,
    }
  }

  private async catalogue(
    harness: HarnessLike, context: RouteContext,
  ): Promise<CatalogEntry[]> {
    const listed = await this.coalesceDiscovery(
      `${context.site}\0${context.accountId ?? ""}`,
      () => harness.models({
        site: context.site,
        ...(context.accountId ? { account: context.accountId } : {}),
      }))
    const models = listed.models as CatalogEntry[]
    this.cacheToolEvidence(context, models)
    return models
  }

  private evidenceKey(context: RouteContext, model: string): string {
    return `${context.site}\0${context.accountId ?? ""}\0${model}`
  }

  private cacheToolEvidence(context: RouteContext, catalog: CatalogEntry[]): void {
    if (this.disposed) return
    const now = Date.now()
    // Expired entries are pruned on every catalogue read so the map
    // cannot grow without bound across model identities.
    for (const [key, entry] of this.toolEvidence)
      if (entry.until <= now) this.toolEvidence.delete(key)
    const seen = new Set<string>()
    for (const entry of catalog) {
      if (!entry?.id) continue
      const decision = toolUseDecision(catalog, entry.id, now, context.site, context.accountId)
      seen.add(this.evidenceKey(context, decision.modelId))
      seen.add(this.evidenceKey(context, entry.id))
      if (!decision.allowed) {
        // Q9: a fresh catalogue denial evicts any cached positive
        // evidence at once, instead of serving it for up to 60s.
        this.toolEvidence.delete(this.evidenceKey(context, decision.modelId))
        this.toolEvidence.delete(this.evidenceKey(context, entry.id))
        continue
      }
      const until = Math.min(
        now + TOOL_EVIDENCE_CACHE_MS, decision.expiresAt ?? now + TOOL_EVIDENCE_CACHE_MS)
      if (until > now)
        this.toolEvidence.set(this.evidenceKey(context, decision.modelId),
          { decision, until })
    }
    // Q9: models absent from the fresh catalogue lose cached
    // evidence for this site+account too (revoked/removed rows).
    const prefix = `${context.site}\0${context.accountId ?? ""}\0`
    for (const key of [...this.toolEvidence.keys()])
      if (key.startsWith(prefix) && !seen.has(key))
        this.toolEvidence.delete(key)
  }

  /**
   * Tool-schema gate: DSH offers its active schemas on every agent
   * turn, so schemas reach the website only for an exact identity
   * with validated L4+ proof or a live owner opt-in. Discovery for
   * the gate is the same coalesced catalogue read list/resolve use;
   * a denial spends no website turn and is never cached.
   */
  private async ensureToolUseAllowed(
    harness: HarnessLike, context: RouteContext, model: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const cached = this.toolEvidence.get(this.evidenceKey(context, model))
    if (cached && cached.until > Date.now()) return
    if (cached) this.toolEvidence.delete(this.evidenceKey(context, model))
    let catalog: CatalogEntry[]
    try {
      // Abortable wait: a cancelled turn stops waiting for gate
      // discovery promptly instead of riding it to completion. The
      // coalesced discovery itself is not cancelled (other callers
      // may share it; it sends no chat).
      catalog = await awaitWithAbort(this.catalogue(harness, context), signal)
    } catch (error) {
      if (signal?.aborted) throw sanitizedAbortReason()
      throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))
    }
    if (signal?.aborted) throw sanitizedAbortReason()
    this.assertNotDisposed()
    const decision = toolUseDecision(catalog, model, Date.now(), context.site, context.accountId)
    if (!decision.allowed) {
      // Carry the gate's exact stage/next step into the refusal, and
      // stamp the proven pre-dispatch truth: no schemas, no turn sent.
      const refusal = new Error(
        decision.code ?? "BROWSER_TOOL_OPT_IN_REQUIRED") as Error & {
          innerStage?: string; nextStep?: string
          dispatchAttempted: boolean; dispatchState: string }
      refusal.innerStage = decision.innerStage
      refusal.nextStep = decision.nextStep
      refusal.dispatchAttempted = false
      refusal.dispatchState = "not-dispatched"
      throw failureOf(refusal)
    }
  }

  providerInfo(provider: string) {
    this.assertNotDisposed()
    // providerName also validates the exact allowlisted route. Once
    // the registry harness is loaded, a per-account route shows its
    // account label; before that, the short account ID suffix.
    const accountId = accountForProvider(provider)
    if (accountId && this.resolvedHarness) {
      try {
        const context = this.routeContext(this.resolvedHarness, provider)
        if (context.account?.displayName)
          return { id: provider, name: context.account.displayName }
      } catch {}
    }
    return { id: provider, name: providerName(provider) }
  }

  providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    // Zero retries, and the only "retryable" code is a sentinel this
    // adapter never emits (DSH rejects an empty list): an uncertain
    // website turn must never be replayed by the host retry plugin.
    return resolveRetryPolicy(
      { mode: "normal", maxRetries: 0, retryableCodes: ["MAXROUTER_NEVER_RETRY"] },
      "maxrouter-browser",
    )
  }

  async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    if (signal?.aborted) throw sanitizedAbortReason()
    // H26-10: validate the provider route before loading the
    // harness, and wrap routeContext/listSites failures in the
    // coded failure shape instead of escaping raw.
    try { providerRoute(provider) } catch (error) { throw failureOf(error) }
    const harness = await this.harness().catch((error) => { throw failureOf(error) })
    this.assertNotDisposed()
    let context: RouteContext
    try { context = this.routeContext(harness, provider) }
    catch (error) { throw failureOf(error) }
    // Same fail-closed gate as listModels: an unmapped, unconnected
    // or unknown/disabled account never reaches catalogue discovery
    // (or a browser launch). Resolution is an explicit selection, so
    // the gate is a precise coded throw carrying lastDiscoveryError,
    // never a silent miss.
    if (context.gate) {
      const error = new Error(context.gate)
      this.noteDiscoveryError(harness, context.site, error, context.accountId)
      throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))
    }
    let models: CatalogEntry[]
    try {
      // Coalesced with any concurrent list/resolve for this
      // site+account; one caller's abort does not cancel another
      // caller's discovery (discovery sends no chat and is
      // runtime-bounded), but the aborting caller stops waiting
      // promptly instead of riding the full discovery to completion.
      models = await awaitWithAbort(this.catalogue(harness, context), signal)
    } catch (error) {
      if (signal?.aborted) throw sanitizedAbortReason()
      throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))
    }
    if (signal?.aborted) throw sanitizedAbortReason()
    this.assertNotDisposed()
    try {
      return resolvedModelFromCatalog(provider, model, models, Date.now(), context.accountId)
    } catch (error) { throw failureOf(error) }
  }

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    try { providerRoute(provider) } catch (error) { throw failureOf(error) }
    const harness = await this.harness().catch((error) => { throw failureOf(error) })
    this.assertNotDisposed()
    let context: RouteContext
    try { context = this.routeContext(harness, provider) }
    catch (error) { throw failureOf(error) }
    if (context.gate) {
      // Enumerating all routes must not fail on the gated sites, so
      // listing still returns no selectable models — but never
      // silently: the coded gate is recorded as lastDiscoveryError
      // and logged once per provider+code until the gate clears.
      const error = new Error(context.gate)
      this.noteDiscoveryError(harness, context.site, error, context.accountId)
      const key = `${provider}:${context.gate}`
      if (!this.gateDiagnostics.has(key)) {
        this.gateDiagnostics.add(key)
        console.error(`maxrouter: model discovery unavailable for ${provider} (${context.site}): ${context.gate}; lastDiscoveryError=${JSON.stringify(this.lastDiscoveryError(harness, context.site, context.accountId))}; returning no selectable models; no automatic retry was sent`)
      }
      return []
    }
    for (const key of [...this.gateDiagnostics])
      if (key.startsWith(`${provider}:`)) this.gateDiagnostics.delete(key)
    try {
      // A coded discovery throw surfaces precisely with the recorded
      // lastDiscoveryError; the host's previous inventory is not
      // replaced by a silent empty list, and nothing is retried.
      const models = await this.catalogue(harness, context)
      this.assertNotDisposed()
      return listedModelInfos(provider, models, Date.now(), context.accountId)
    } catch (error) {
      if (!this.lastDiscoveryError(harness, context.site, context.accountId))
        this.noteDiscoveryError(harness, context.site, error, context.accountId)
      throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))
    }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.assertNotDisposed()
    if (options.signal?.aborted) throw sanitizedAbortReason()
    const unsupported = unsupportedControls(options)
    if (unsupported.length) {
      throw LlmError.fromFailure({
        code: "UNSUPPORTED_OPTION",
        message: unsupportedControlsMessage(options),
      })
    }
    // Validate the route/session/history shape before any harness or
    // browser work; the account-bound request is rebuilt below once
    // the route's account is resolved.
    try { browserChatRequest(options); providerRoute(options.provider) }
    catch (error) { throw failureOf(error) }

    const harness = await this.harness().catch((error) => { throw failureOf(error) })
    this.assertNotDisposed()
    let context: RouteContext
    try { context = this.routeContext(harness, options.provider) }
    catch (error) { throw failureOf(error) }
    if (context.gate) {
      const error = new Error(context.gate)
      this.noteDiscoveryError(harness, context.site, error, context.accountId)
      throw failureOf(error, this.lastDiscoveryError(harness, context.site, context.accountId))
    }
    // Tool schemas are gated on exact-identity L4 proof or a live
    // owner opt-in; plain chat (and a tool-result continuation with
    // no schemas re-offered) is not gated here.
    // toolChoice "none" offers no schemas (bridge drops them), so it
    // is plain chat and must not hit the tool-evidence gate.
    const toolChoice = (options as unknown as Record<string, unknown>).toolChoice
    if (options.tools?.length && toolChoice !== "none")
      await this.ensureToolUseAllowed(harness, context, options.model, options.signal)

    let request: HarnessChat
    try { request = browserChatRequest(options, context.accountId) }
    catch (error) { throw failureOf(error) }

    let result: HarnessResult
    try { result = await harness.chat(request, options.signal) }
    catch (error) {
      if (options.signal?.aborted) {
        // A plain AbortError here would hide that the turn may
        // already have been sent, inviting a duplicate resend. Only
        // a proven not-dispatched failure stays a plain abort; a
        // precise coded failure keeps its code (with dispatch state
        // in the descriptor), and anything else surfaces as the
        // exact uncertain state with a do-not-resend next step.
        if (dispatchStateOf(error) === "not-dispatched")
          throw sanitizedAbortReason()
        const coded = error instanceof Error
          && /^[A-Z][A-Z0-9_]{2,63}(:|$)/.test(error.message)
        throw failureOf(coded ? error : abortedChatError(error))
      }
      throw failureOf(error)
    }

    // Aborted while the website turn completed: emit nothing. The
    // landed answer stays recorded host-side by the runtime cache;
    // a cancelled step must not receive chunks as if it finished.
    // The failure names the completed dispatch explicitly — a plain
    // AbortError would read as "never sent" and invite a resend of
    // a turn the website already answered.
    if (options.signal?.aborted || this.disposed)
      throw failureOf(abortedChatError(
        { dispatchAttempted: (result as { dispatchCount?: unknown })
            .dispatchCount !== 0 }, true))
    let chunks: StreamChunk[]
    // Pass the exact host toolChoice through: resultChunks refuses
    // a landed result that violates a forced choice (or a guard /
    // Arena refusal) instead of emitting it as a finished step.
    try { chunks = resultChunks(result, toolChoice === "none" ? undefined : options.tools, toolChoice) }
    catch (error) {
      // EMPTY_RESPONSE keeps its host code, but the message carries
      // the post-dispatch stamp guidance: the turn already landed,
      // so a bare "empty response" must not invite a resend.
      if (error instanceof Error
        && (error as { code?: unknown }).code === "EMPTY_RESPONSE")
        throw LlmError.fromFailure({ code: "EMPTY_RESPONSE",
          message: failureDescriptor(error).message })
      throw failureOf(error)
    }
    // H37-9/Q5: recheck between chunks — an abort/dispose landing
    // while the host consumes the stream stops further emission
    // instead of delivering the rest as a finished step.
    for (const chunk of chunks) {
      if (options.signal?.aborted || this.disposed)
        throw failureOf(abortedChatError(
          { dispatchAttempted: (result as { dispatchCount?: unknown })
              .dispatchCount !== 0 }, true))
      yield chunk
    }
  }

  async dispose(): Promise<void> {
    // Idempotent and terminal from the first call: concurrent and
    // repeat dispose() share one teardown, and every later
    // operational call refuses with BROWSER_RUNTIME_CLOSED instead
    // of operating on (or resurrecting) torn-down state. A harness
    // teardown failure is shared by repeat calls, never swallowed
    // into a false clean dispose.
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.toolEvidence.clear()
    this.gateDiagnostics.clear()
    this.disposePromise = (async () => {
      // Never construct the harness just to dispose it: an adapter
      // that was registered but never used owns nothing to release
      // (but it is still disposed: later calls refuse above).
      if (!this.resolvedHarness && !this.harnessPromise) return
      const harness = await this.loadHarness().catch(() => null)
      await harness?.dispose()
    })()
    return this.disposePromise
  }
}

export function apply(ctx: Context, config: Config): void {
  validateProviderRoutes(config.providers)
  const adapter = new MaxRouterBrowserAdapter()
  // DSH's registerAdapter owns its route registration through the LLM service lifecycle.
  // Keep only the browser harness disposal in this plugin's own scope.
  // Q5 rollback: if either registration step throws, dispose the
  // adapter instead of leaving a registered adapter with no
  // disposal effect (or a live harness nobody owns).
  try {
    ctx.llm.registerAdapter(config.providers, adapter)
    ctx.effect(() => () => adapter.dispose())
  } catch (error) {
    void adapter.dispose().catch(() => {})
    throw error
  }
}

/** Pre-rename class name, kept as a compatibility alias. */
export const MultiverseBrowserAdapter = MaxRouterBrowserAdapter
