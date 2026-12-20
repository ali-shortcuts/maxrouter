import type { Context } from "@deepseek-ai/cordis"
import Schema from "@deepseek-ai/schemastery"
import { LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm"
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, ResolvedRetryPolicy, StreamChunk } from "@deepseek-ai/dsh-llm"
import { BrowserHarness } from "maxrouter/harness"
import type { HarnessChat, HarnessResult } from "maxrouter/harness"
import { browserChatRequest, createDiscoveryCoalescer, failureDescriptor, listedModelInfos, modelGateError, providerName, resultChunks, resolvedModelFromCatalog, sanitizedAbortReason, sanitizedFailureCause, siteForProvider, unsupportedControls, unsupportedControlsMessage, validateProviderRoutes } from "./bridge.ts"
import type { MaxRouterSite } from "./bridge.ts"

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

export class MaxRouterBrowserAdapter extends LlmAdapter {
  // Concurrent list/resolve for one site shares a single browser
  // discovery; a failure is shared once, never retried or cached.
  private readonly coalesceDiscovery = createDiscoveryCoalescer()
  // Gate diagnostics already logged, per provider+code: enumerating
  // the seven routes must not log-storm the five gated sites.
  private readonly gateDiagnostics = new Set<string>()

  constructor(private readonly harness = new BrowserHarness()) { super() }

  private lastDiscoveryError(site: MaxRouterSite): unknown {
    try { return this.harness.lastDiscoveryError(site) } catch { return null }
  }

  // Record a discovery failure the harness did not record itself (gate
  // refusal, empty catalogue) so lastDiscoveryError is shown in site
  // status too, not only in this call's error/log line. Best-effort:
  // recording must never mask the precise coded failure.
  private noteDiscoveryError(site: MaxRouterSite, error: unknown): void {
    try {
      const record = (this.harness as { recordDiscovery?: unknown }).recordDiscovery
      if (typeof record === "function") record.call(this.harness, site, error)
    } catch {}
  }

  private async catalogue(site: MaxRouterSite) {
    const listed = await this.coalesceDiscovery(site, () => this.harness.models({ site }))
    return listed.models
  }

  providerInfo(provider: string) {
    // providerName also validates the exact allowlisted route.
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
    const site = siteForProvider(provider)
    // Same fail-closed gate as listModels: an unmapped or unconnected
    // site never reaches catalogue discovery (or a browser launch).
    // Resolution is an explicit selection, so the gate is a precise
    // coded throw carrying lastDiscoveryError, never a silent miss.
    const gate = modelGateError(this.harness.listSites().find((item) => item.id === site))
    if (gate) {
      const error = new Error(gate)
      this.noteDiscoveryError(site, error)
      throw failureOf(error, this.lastDiscoveryError(site))
    }
    let models
    try {
      // Coalesced with any concurrent list/resolve for this site; one
      // caller's abort does not cancel another caller's discovery
      // (discovery sends no chat and is runtime-bounded), but the
      // aborting caller stops waiting promptly instead of riding
      // the full discovery to completion.
      models = signal
        ? await Promise.race([
            this.catalogue(site),
            new Promise<never>((_resolve, reject) => {
              if (signal.aborted) reject(sanitizedAbortReason())
              else signal.addEventListener("abort",
                () => reject(sanitizedAbortReason()), { once: true })
            })
          ])
        : await this.catalogue(site)
    } catch (error) {
      if (signal?.aborted) throw sanitizedAbortReason()
      throw failureOf(error, this.lastDiscoveryError(site))
    }
    if (signal?.aborted) throw sanitizedAbortReason()
    try {
      return resolvedModelFromCatalog(provider, model, models)
    } catch (error) { throw failureOf(error) }
  }

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const site = siteForProvider(provider)
    const gate = modelGateError(this.harness.listSites().find((item) => item.id === site))
    if (gate) {
      // Enumerating all seven routes must not fail on the gated sites,
      // so listing still returns no selectable models — but never
      // silently: the coded gate is recorded as lastDiscoveryError
      // and logged once per provider+code until the gate clears.
      const error = new Error(gate)
      this.noteDiscoveryError(site, error)
      const key = `${provider}:${gate}`
      if (!this.gateDiagnostics.has(key)) {
        this.gateDiagnostics.add(key)
        console.error(`maxrouter: model discovery unavailable for ${provider} (${site}): ${gate}; lastDiscoveryError=${JSON.stringify(this.lastDiscoveryError(site))}; returning no selectable models; no automatic retry was sent`)
      }
      return []
    }
    for (const key of [...this.gateDiagnostics])
      if (key.startsWith(`${provider}:`)) this.gateDiagnostics.delete(key)
    try {
      // A coded discovery throw surfaces precisely with the recorded
      // lastDiscoveryError; the host's previous inventory is not
      // replaced by a silent empty list, and nothing is retried.
      return listedModelInfos(provider, await this.catalogue(site))
    } catch (error) {
      if (!this.lastDiscoveryError(site)) this.noteDiscoveryError(site, error)
      throw failureOf(error, this.lastDiscoveryError(site))
    }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const unsupported = unsupportedControls(options)
    if (unsupported.length) {
      throw LlmError.fromFailure({
        code: "UNSUPPORTED_OPTION",
        message: unsupportedControlsMessage(options),
      })
    }

    let request: HarnessChat
    try { request = browserChatRequest(options) }
    catch (error) { throw failureOf(error) }

    let result: HarnessResult
    try { result = await this.harness.chat(request, options.signal) }
    catch (error) {
      if (options.signal?.aborted) throw sanitizedAbortReason()
      throw failureOf(error)
    }

    // Aborted while the website turn completed: emit nothing. The
    // landed answer stays recorded host-side by the runtime cache;
    // a cancelled step must not receive chunks as if it finished.
    if (options.signal?.aborted) throw sanitizedAbortReason()
    let chunks: StreamChunk[]
    try { chunks = resultChunks(result, options.tools) }
    catch (error) {
      if (error instanceof Error && error.message === "EMPTY_RESPONSE")
        throw LlmError.fromFailure({ code: "EMPTY_RESPONSE", message: "MaxRouter website returned an empty response." })
      throw failureOf(error)
    }
    yield* chunks
  }

  async dispose(): Promise<void> { await this.harness.dispose() }
}

export function apply(ctx: Context, config: Config): void {
  validateProviderRoutes(config.providers)
  const adapter = new MaxRouterBrowserAdapter()
  // DSH's registerAdapter owns its route registration through the LLM service lifecycle.
  // Keep only the browser harness disposal in this plugin's own scope.
  ctx.llm.registerAdapter(config.providers, adapter)
  ctx.effect(() => () => adapter.dispose())
}

/** Pre-rename class name, kept as a compatibility alias. */
export const MultiverseBrowserAdapter = MaxRouterBrowserAdapter
