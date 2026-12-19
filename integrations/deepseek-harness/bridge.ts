import { createHash, randomUUID } from "node:crypto"
import type { GenerateOptions, LlmResolvedModelInfo } from "@deepseek-ai/dsh-llm"
import type { HarnessChat, HarnessMessage, HarnessTool } from "opencode-multiverse-auth/harness"

const PROVIDER_SITES = Object.freeze({
  "multiverse-duckai": "duckai",
  "multiverse-g4f": "g4f",
  "multiverse-askai": "askai",
  "multiverse-t3-chat": "t3-chat",
  "multiverse-gemma": "gemma",
  "multiverse-infinall": "infinall",
  "multiverse-arena": "arena",
} as const)

const PROVIDER_NAMES = Object.freeze({
  "multiverse-duckai": "Multiverse · Duck.ai",
  "multiverse-g4f": "Multiverse · G4F Chat",
  "multiverse-askai": "Multiverse · AskAI.free",
  "multiverse-t3-chat": "Multiverse · T3 Chat",
  "multiverse-gemma": "Multiverse · Gemma AI",
  "multiverse-infinall": "Multiverse · Infinall",
  "multiverse-arena": "Multiverse · Arena",
} as const)

export type MultiverseProvider = keyof typeof PROVIDER_SITES
export type MultiverseSite = typeof PROVIDER_SITES[MultiverseProvider]

export function providerName(provider: string): string {
  const name = PROVIDER_NAMES[provider as MultiverseProvider]
  if (!name) throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
  return name
}

export function siteForProvider(provider: string): MultiverseSite {
  const site = PROVIDER_SITES[provider as MultiverseProvider]
  if (!site) throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
  return site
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

function openAiTools(tools: GenerateOptions["tools"]): HarnessTool[] | undefined {
  if (!tools || tools.length === 0) return undefined
  return tools.map((tool) => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || !tool.parameters || tool.parameters.type !== "object")
      throw new Error("BROWSER_TOOL_SCHEMA_INVALID")
    return {
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }
  })
}

/** Convert DSH history and schemas to the bounded browser bridge's OpenAI-shaped request. */
export function browserChatRequest(options: GenerateOptions): HarnessChat {
  const site = siteForProvider(options.provider)
  const tools = openAiTools(options.tools)
  const hasHistory = options.messages.some((message) => message.role === "assistant" || message.role === "tool")
  if ((tools?.length || hasHistory) && !options.sessionId) throw new Error("BROWSER_SESSION_ID_REQUIRED")

  const messages: HarnessMessage[] = []
  if (options.system) messages.push({ role: "system", content: options.system })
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
      messages.push({
        role: "tool",
        tool_call_id: String(message.toolCallId),
        content: message.isError ? `Tool execution failed: ${projected.text}` : projected.text,
      })
    } else if (message.role === "system" || message.role === "developer" || message.role === "user" || message.role === "assistant") {
      messages.push({ role: message.role, content: projected.text })
    } else {
      throw new Error("BROWSER_TOOL_HISTORY_INVALID")
    }
  }
  if (messages.length === 0) throw new Error("INVALID_MESSAGES")
  const conversationId = options.sessionId
    ? createHash("sha256").update(String(options.sessionId)).digest("hex")
    : randomUUID()
  return {
    site,
    model: options.model,
    messages,
    conversationId,
    agent: `deepseek-harness:${options.provider}`,
    ...(tools ? { tools } : {}),
  }
}

export type BrowserBridgeResult =
  | { text: string; toolCall?: never }
  | { text: string; toolCall: { id: string; type: "function"; function: { name: string; arguments: string } } }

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
  return unsupported
}

/** Reject unsupported or duplicated DSH route configuration during plugin setup. */
export function validateProviderRoutes(providers: string[]): void {
  if (!Array.isArray(providers) || providers.length === 0 || new Set(providers).size !== providers.length) {
    throw new Error("BROWSER_PROVIDER_CONFIG_INVALID")
  }
  for (const provider of providers) siteForProvider(provider)
}

/** Resolve only an exact model currently selectable in the live site catalogue. */
export function resolvedModelFromCatalog(
  provider: string,
  model: string,
  catalog: readonly { id: string; name: string }[],
): LlmResolvedModelInfo {
  siteForProvider(provider)
  const entry = catalog.find((candidate) => candidate.id === model)
  if (!entry) throw new Error("BROWSER_MODEL_UNAVAILABLE")
  return { provider, id: model, name: entry.name, inputModalities: ["text"] as const }
}
