import { createHash, randomUUID } from "node:crypto"
import type { GenerateOptions } from "@deepseek-ai/dsh-llm"
import type { HarnessChat, HarnessMessage, HarnessTool } from "opencode-multiverse-auth/harness"

const PROVIDER_SITES = Object.freeze({
  "multiverse-duckai": "duckai",
  "multiverse-gemma": "gemma",
} as const)

export type MultiverseProvider = keyof typeof PROVIDER_SITES
export type MultiverseSite = typeof PROVIDER_SITES[MultiverseProvider]

export function siteForProvider(provider: string): MultiverseSite {
  const site = PROVIDER_SITES[provider as MultiverseProvider]
  if (!site) throw new Error("BROWSER_PROVIDER_UNSUPPORTED")
  return site
}

function textBlocks(message: GenerateOptions["messages"][number]): string {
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
    return JSON.stringify({ __multiverseToolCall: toolCalls[0] })
  }
  return texts.join("\n")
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
    const rendered = textBlocks(message)
    if (message.role === "assistant" && rendered.startsWith("{\"__multiverseToolCall\":")) {
      const parsed = JSON.parse(rendered) as { __multiverseToolCall: { id: string; name: string; arguments: string } }
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: [{
          id: parsed.__multiverseToolCall.id,
          type: "function",
          function: { name: parsed.__multiverseToolCall.name, arguments: parsed.__multiverseToolCall.arguments },
        }],
      })
    } else if (message.role === "tool") {
      if (!rendered.trim()) throw new Error("BROWSER_TOOL_RESULT_INVALID")
      messages.push({ role: "tool", tool_call_id: String(message.toolCallId), content: message.isError ? `Tool execution failed: ${rendered}` : rendered })
    } else if (message.role === "system" || message.role === "developer" || message.role === "user" || message.role === "assistant") {
      messages.push({ role: message.role, content: rendered })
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
