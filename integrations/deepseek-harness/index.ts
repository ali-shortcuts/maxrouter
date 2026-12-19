import type { Context } from "@deepseek-ai/cordis"
import Schema from "@deepseek-ai/schemastery"
import { brandString } from "@deepseek-ai/dsh-brand"
import { LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm"
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, ResolvedRetryPolicy, StreamChunk, ToolCallId } from "@deepseek-ai/dsh-llm"
import { BrowserHarness } from "opencode-multiverse-auth/harness"
import type { HarnessChat, HarnessResult } from "opencode-multiverse-auth/harness"
import { browserChatRequest, providerName, resultKind, resolvedModelFromCatalog, siteForProvider, unsupportedControls, validateProviderRoutes } from "./bridge.ts"

export interface Config { providers: string[] }

export const Config: Schema<Config> = Schema.object({
  providers: Schema.array(Schema.string()).default([
    "multiverse-duckai",
    "multiverse-g4f",
    "multiverse-askai",
    "multiverse-t3-chat",
    "multiverse-gemma",
    "multiverse-infinall",
    "multiverse-arena",
  ]),
})

export const name = "multiverse-browser-llm"
export const inject = ["llm"]

function failureOf(error: unknown): LlmError {
  const raw = error instanceof Error ? error.message : ""
  const code = /^[A-Z][A-Z0-9_]+/.exec(raw)?.[0] ?? "BROWSER_OPERATION_FAILED"
  return LlmError.fromFailure({
    code: `MULTIVERSE_${code}`,
    message: `Multiverse browser provider failed (${code}). Inspect the local browser status before trying again.`,
  }, { cause: error })
}

export class MultiverseBrowserAdapter extends LlmAdapter {
  constructor(private readonly harness = new BrowserHarness()) { super() }

  providerInfo(provider: string) {
    // providerName also validates the exact allowlisted route.
    return { id: provider, name: providerName(provider) }
  }

  providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy({ mode: "normal", maxRetries: 0 }, "multiverse-browser")
  }

  async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    try {
      const site = siteForProvider(provider)
      const listed = await this.harness.models({ site }, signal)
      return resolvedModelFromCatalog(provider, model, listed.models)
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error
      throw failureOf(error)
    }
  }

  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const site = siteForProvider(provider)
    const status = this.harness.listSites().find((item) => item.id === site)
    if (!status?.mappingReady || !status.connectionConfigured) return []
    try {
      const listed = await this.harness.models({ site })
      return listed.models.map((model) => ({
        provider,
        id: model.id,
        name: model.name,
        inputModalities: ["text"] as const,
      }))
    } catch (error) { throw failureOf(error) }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const unsupported = unsupportedControls(options)
    if (unsupported.length) {
      throw LlmError.fromFailure({
        code: "UNSUPPORTED_OPTION",
        message: `Multiverse browser UI cannot honour these DSH controls: ${unsupported.join(", ")}.`,
      })
    }

    let request: HarnessChat
    try { request = browserChatRequest(options) }
    catch (error) { throw failureOf(error) }

    let result: HarnessResult
    try { result = await this.harness.chat(request, options.signal) }
    catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error
      throw failureOf(error)
    }

    if (resultKind(result) === "tool-call" && result.toolCall) {
      const id = brandString<ToolCallId>(result.toolCall.id)
      const name = result.toolCall.function.name
      const args = result.toolCall.function.arguments
      yield { type: "block-start", index: 0, blockType: "tool-call" }
      yield { type: "tool-call-delta", index: 0, id, name, argumentsDelta: args }
      yield { type: "block-end", index: 0, block: { type: "tool-call", id, name, arguments: args } }
      yield { type: "finish", reason: { kind: "tool-calls" } }
      return
    }

    if (typeof result.text !== "string" || !result.text.trim())
      throw LlmError.fromFailure({ code: "EMPTY_RESPONSE", message: "Multiverse website returned an empty response." })
    const value = result.text
    yield { type: "block-start", index: 0, blockType: "text" }
    yield { type: "text-delta", index: 0, text: value }
    yield { type: "block-end", index: 0, block: { type: "text", text: value } }
    yield { type: "finish", reason: { kind: "stop" } }
  }

  async dispose(): Promise<void> { await this.harness.dispose() }
}

export function apply(ctx: Context, config: Config): void {
  validateProviderRoutes(config.providers)
  const adapter = new MultiverseBrowserAdapter()
  // DSH's registerAdapter owns its route registration through the LLM service lifecycle.
  // Keep only the browser harness disposal in this plugin's own scope.
  ctx.llm.registerAdapter(config.providers, adapter)
  ctx.effect(() => () => adapter.dispose())
}
