import { randomUUID } from "node:crypto"
import { BrowserRuntime, profileOf } from "./runtime.mjs"
import { parseSiteCookies } from "./cookies.mjs"
import { siteById, requireChatMapping } from "./sites.mjs"
import { readBridgeBody } from "./request-body.mjs"
import { optionsForSite } from "./config.mjs"
import { conversationScope, CONVERSATION_HEADER, AGENT_HEADER, validConversationKey, digest } from "./conversations.mjs"

const DUMMY_BASE = "https://multiverse-browser.invalid/v1"
const CODES = new Set([
  "BROWSER_SIGN_IN_CANCELLED", "BROWSER_SIGN_IN_TIMEOUT", "BROWSER_LAUNCH_FAILED", "BROWSER_SIGN_IN_FAILED", "BROWSER_CONNECTIONS_BUSY",
  "BROWSER_GOOGLE_NOT_AVAILABLE", "BROWSER_CONNECTIONS_CLEANUP_PENDING",
  "BROWSER_ACCESS_DENIED", "BROWSER_RATE_LIMITED", "BROWSER_SITE_UNAVAILABLE", "BROWSER_NAVIGATION_TIMEOUT", "BROWSER_NAVIGATION_FAILED",
  "BROWSER_SESSION_TAB_CLOSED", "BROWSER_RUNTIME_CLOSED", "BROWSER_SIGN_IN_IN_PROGRESS", "BROWSER_PROFILE_UNAVAILABLE", "BROWSER_MAPPING_REQUIRED", "BROWSER_LAYOUT_CHANGED", "BROWSER_UI_TIMEOUT", "BROWSER_CONTROL_OBSTRUCTED", "BROWSER_LOGIN_REQUIRED", "BROWSER_TEXT_ONLY",
  "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED", "COOKIE_IMPORT_NAME_REQUIRED", "COOKIE_IMPORT_INVALID",
  "COOKIE_IMPORT_WRONG_SITE", "COOKIE_IMPORT_EXPIRED", "COOKIE_IMPORT_RESTART_REQUIRED",
  "BROWSER_NOT_READY", "BROWSER_RESPONSE_TOO_LARGE", "BROWSER_COMPOSER_MISMATCH", "BROWSER_CONNECTIONS_UNAVAILABLE",
  "BROWSER_CONFIG_INVALID_JSON", "BROWSER_CONFIG_INVALID_SITE", "BROWSER_CONFIG_INVALID_SITES",
  "BROWSER_CONFIG_TOO_LARGE", "BROWSER_CONFIG_UNREADABLE", "BROWSER_CONNECTIONS_INVALID",
  "BROWSER_CONNECTIONS_UNREADABLE", "INVALID_BROWSER_PROFILE", "UNSAFE_BROWSER_PROFILE_DIRECTORY",
  "INVALID_BROWSER_AUTH_MODE", "INVALID_BROWSER_OPTIONS", "BROWSER_ONLY_POLICY",
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_SEND_DISABLED", "BROWSER_SEND_NOT_DISPATCHED", "BROWSER_CHAT_NOT_EMPTY", "BROWSER_SITE_ERROR", "BROWSER_AMBIGUOUS_RESPONSE",
  "BROWSER_RESPONSE_TIMEOUT", "BROWSER_MODEL_UNAVAILABLE", "BROWSER_CATALOGUE_UNAVAILABLE",
  "BROWSER_CATALOGUE_AMBIGUOUS", "BROWSER_TRANSCRIPT_TOO_LARGE", "BROWSER_USER_TURN_REQUIRED",
  "BROWSER_MODEL_REQUIRED", "BROWSER_SINGLE_RESPONSE_ONLY", "BROWSER_UNSUPPORTED_PARAMETER", "INVALID_MESSAGES",
  "BROWSER_TOOL_SCHEMA_INVALID", "BROWSER_TOOL_SCHEMA_UNSUPPORTED", "BROWSER_TOOL_CALL_REQUIRED", "BROWSER_TOOL_CALL_INVALID", "BROWSER_TOOL_CALL_NOT_ALLOWED", "BROWSER_TOOL_HISTORY_INVALID", "BROWSER_TOOL_RESULT_INVALID",
  "BROWSER_INVALID_CONVERSATION", "BROWSER_CONVERSATION_CONFLICT", "BROWSER_CONVERSATION_CLOSED",
  "UNKNOWN_SITE", "INVALID_SELECTORS", "INVALID_MODEL_PICKER", "INVALID_MODEL_ATTRIBUTE",
  "INVALID_BROWSER_CHANNEL", "INVALID_BROWSER_EXECUTABLE", "BROWSER_CONFIG_INVALID",
  "BROWSER_CONVERSATION_ID_REQUIRED", "BROWSER_SESSION_CAPACITY", "BROWSER_TURN_UNCERTAIN", "BROWSER_CONVERSATION_BUSY"
])
// Precise next-step guidance per allowlisted code. Fixed local strings
// only; never page text, selectors, URLs or raw browser messages.
const GUIDANCE = {
  BROWSER_CANCELLED: "The host cancelled or timed out this request; if it had already been dispatched, its completion is still observed and recorded, never replayed.",
  BROWSER_CONVERSATION_BUSY: "A generation is already running in the website tab; wait for it to finish, then send again.",
  BROWSER_TURN_UNCERTAIN: "The previous turn may already have been sent; inspect the website tab before sending anything else. It will not be replayed.",
  BROWSER_CONVERSATION_CLOSED: "That conversation is closed and will not be silently reopened; start a new conversation.",
  BROWSER_CONVERSATION_ID_REQUIRED: "Send the conversation ID from the earlier response so the right tab is reused.",
  BROWSER_CONVERSATION_CONFLICT: "The history or model does not match the open conversation; start a new conversation instead of mixing histories.",
  BROWSER_SESSION_TAB_CLOSED: "Reopen the connection explicitly (Connect website); no browser was restarted automatically.",
  BROWSER_ACCESS_DENIED: "The site refused this browser/network (403). Finish any site check manually in the browser window, then refresh models.",
  BROWSER_RATE_LIMITED: "The site rate-limited this session (429). Wait, then refresh models; limits are never bypassed.",
  BROWSER_MAPPING_REQUIRED: "This site's chat map is not reviewed yet; cookie sign-in can establish the session, but chat stays disabled until the map exists.",
  BROWSER_LOGIN_REQUIRED: "Sign in manually in the isolated browser window (or paste your own site cookie), then reconnect.",
  BROWSER_MODEL_UNAVAILABLE: "That model is not selectable in the website UI right now; refresh models and pick a listed one.",
  BROWSER_CATALOGUE_UNAVAILABLE: "No selectable models were readable; check the browser window is on the chat page, then refresh models.",
  BROWSER_CATALOGUE_AMBIGUOUS: "The model picker showed duplicate identities; check the browser window, then refresh models.",
  BROWSER_CAPTCHA_REQUIRED: "Solve the CAPTCHA/bot check yourself in the open plugin browser window, then send again. It is never solved or bypassed automatically.",
  BROWSER_SEND_DISABLED: "Finish site consent or sign-in manually in the browser window so Send becomes enabled.",
  BROWSER_LAYOUT_CHANGED: "The website layout no longer matches the reviewed map. A sanitized structural snapshot was appended to the local diagnostics log (docs/DIAGNOSTICS.md); send that file instead of screenshots.",
  BROWSER_SEND_NOT_DISPATCHED: "The website did not accept the send click or Enter and nothing was dispatched; check the browser window for an overlay, then send again.",
  BROWSER_CHAT_NOT_EMPTY: "The website tab is not on an empty chat; finish or clear it manually, then retry.",
  BROWSER_SITE_ERROR: "The website showed an error; inspect the browser window before sending again.",
  BROWSER_RESPONSE_TIMEOUT: "Completion was not confirmed; inspect the website tab. The turn may have been sent and will not be replayed.",
  BROWSER_AMBIGUOUS_RESPONSE: "More than one answer was visible; inspect the website tab. Nothing was guessed.",
  BROWSER_SESSION_CAPACITY: "A bounded local safety guard is full. Existing exact cached answers remain readable, but no new website message will be sent until the host/plugin restarts; unresolved turns are never evicted to make room.",
  BROWSER_COMPOSER_MISMATCH: "The website composer altered the prompt; nothing was sent. Shorten the prompt and retry.",
  BROWSER_TRANSCRIPT_TOO_LARGE: "Shorten the conversation history and retry.",
  BROWSER_TEXT_ONLY: "This browser bridge accepts text only; images and attachments remain unsupported.",
  BROWSER_TOOL_CALL_REQUIRED: "The website model did not return the required structured tool request. No local tool was executed; retry with a supported model or perform the step manually.",
  BROWSER_TOOL_CALL_INVALID: "The website model returned a malformed tool request. No local tool was executed.",
  BROWSER_TOOL_CALL_NOT_ALLOWED: "The website model requested a tool not supplied by the host. No local tool was executed.",
  BROWSER_TOOL_SCHEMA_INVALID: "The host supplied an invalid or oversized tool definition. No browser message was sent.",
  BROWSER_TOOL_SCHEMA_UNSUPPORTED: "The browser bridge supports OpenAI-compatible function tools only; legacy function schemas and other tool types are not supported.",
  BROWSER_TOOL_HISTORY_INVALID: "The host returned an invalid tool-call history. No browser message was sent.",
  BROWSER_TOOL_RESULT_INVALID: "The host tool result did not match the outstanding local tool request. No browser message was sent.",
  BROWSER_UNSUPPORTED_PARAMETER: "Remove unsupported request parameters. Sampling options and optional tool schemas are ignored; required native tool calls are not supported."
}
export function safeFailure(error) {
  // A challenge waiting for the human is the precise state even when
  // the host request timed out during the pause; never mask it as a
  // generic cancellation (owner v0.1.6 banner showed TURN_UNCERTAIN
  // with no hint a CAPTCHA was waiting in the browser window).
  const code = String(error?.message || "").split(":", 1)[0]
  if (code === "BROWSER_CAPTCHA_REQUIRED") return code
  // A host timeout while a challenge waits for the human is the
  // challenge state, not a generic cancellation: the banner must
  // tell the owner to solve it in the browser window (owner rounds
  // 4-5 sent nothing and the bare timeout named no cause).
  if (error?.challengeWaiting) return "BROWSER_CAPTCHA_REQUIRED"
  // A host abort/timeout is a cancellation with its stage detail, not
  // a layout or UI-timeout failure (owner banner showed the first
  // failing model's layout code while later probes died on timeout).
  if (error?.hostAborted) return "BROWSER_CANCELLED"
  return CODES.has(code) ? code : error?.name === "AbortError" ? "BROWSER_CANCELLED" : error?.name === "TimeoutError" ? "BROWSER_UI_TIMEOUT" : "BROWSER_OPERATION_FAILED"
}
function modelRecords(models) {
  return Object.fromEntries([...models.values()].map((model) => [model.id, {
    id: model.id, name: model.name, tool_call: true, attachment: false,
    // Unknown website limits are not represented as verified provider limits.
    modalities: { input: ["text"], output: ["text"] }
  }]))
}
// Prompt-time check for the cookie-paste method's inline field. The
// host calls this before accepting the answer, so an invalid paste is
// refused with no browser launch at all. Row-level detail only (row
// index + rule), never a cookie name, domain value, or value — the same
// detail the helper page reports.
function cookiePastePromptError(value, site) {
  try { parseSiteCookies(value, site); return null }
  catch (error) {
    const rowDetail = typeof error?.rowIndex === "number" && typeof error?.rule === "string"
      ? ` Cookie row ${error.rowIndex + 1}: ${error.rule}. No cookie name or value is shown.`
      : ""
    if (error?.message === "COOKIE_IMPORT_NAME_REQUIRED") return "The pasted value has no cookie name. Copy the selected site's cookie name too and use name=value, or paste its JSON export. Cookie names are not guessed for this site."
    if (error?.message === "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED") return `Google cookies are never accepted.${rowDetail}`
    if (error?.message === "COOKIE_IMPORT_WRONG_SITE") return `Cookies must belong to this site.${rowDetail}`
    if (error?.message === "COOKIE_IMPORT_EXPIRED") return `A cookie has expired.${rowDetail}`
    return "Invalid own-site cookie paste. A value alone has no cookie name. Paste it as name=value (for example session=...) or paste the JSON export."
  }
}
export function responseFor(text, model, stream, conversationId, toolCall = null) {
  const headers = conversationId ? { [CONVERSATION_HEADER]: conversationId, "cache-control": "no-store" } : { "cache-control": "no-store" }
  const conversation = conversationId ? { conversation_id: conversationId } : {}
  const id = `chatcmpl-browser-${randomUUID()}`
  const created = Math.floor(Date.now() / 1000)
  const toolMessage = toolCall
    ? { role: "assistant", content: null, tool_calls: [toolCall] }
    : { role: "assistant", content: text }
  const finish = toolCall ? "tool_calls" : "stop"
  if (!stream) return Response.json({ ...conversation, id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: toolMessage, finish_reason: finish }] }, { headers })
  // Buffered compatibility SSE. The website itself still emits ordinary text;
  // the validated envelope is shaped as one host-native tool call here.
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ ...conversation, id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  const delta = toolCall
    ? { role: "assistant", tool_calls: [{ index: 0, ...toolCall }] }
    : { role: "assistant", content: text }
  return new Response(chunk(delta) + chunk({}, finish) + "data: [DONE]\n\n", {
    headers: { ...headers, "content-type": "text/event-stream" }
  })
}
export function defineBrowserProvider(siteId) {
  const site = siteById(siteId)
  return async function plugin(_input, options = {}) {
    const runtime = new BrowserRuntime(siteId, optionsForSite(siteId, options))
    let mappingRequired = false
    try { requireChatMapping(runtime.selectors) } catch { mappingRequired = true }
    const refreshActions = [
      { id: "refresh-models", label: "Refresh models from connected session" },
      { id: "list-conversations", label: "List managed conversation IDs" },
      { id: "close-conversation", label: "Close a managed conversation tab" }
    ]
    return {
      dispose: () => runtime.dispose(),
      async "chat.headers"(input, output) {
        const provider = input?.model?.providerID ?? input?.provider?.id
        if (provider !== siteId || !output?.headers) return
        // Fail closed: stale or spoofed scope headers never survive this
        // provider's hook, and an invalid agent identity never degrades
        // into the shared unscoped namespace.
        delete output.headers[CONVERSATION_HEADER]
        delete output.headers[AGENT_HEADER]
        if (!validConversationKey(input?.sessionID)) return
        const agent = input.agent
        if (agent !== undefined && agent !== null && agent !== "" && (typeof agent !== "string" || !agent.trim() || agent.length > 256)) return
        output.headers[CONVERSATION_HEADER] = input.sessionID
        if (typeof agent === "string" && agent.trim()) output.headers[AGENT_HEADER] = digest(agent.trim())
      },
      async config(config) {
        config.provider ||= {}
        config.provider[siteId] = {
          name: site.label, npm: "@ai-sdk/openai-compatible", api: DUMMY_BASE,
          options: { baseURL: DUMMY_BASE, apiKey: "local-browser-only", maxRetries: 0 }, models: {}
        }
      },
      auth: {
        actions: refreshActions,
        async action(name, getAuth, payload = {}) {
          const profile = profileOf(await getAuth?.(), siteId)
          if (!profile) return { ok: false, message: "BROWSER_LOGIN_REQUIRED" }
          try {
            if (name === "list-conversations") return { ok: true, conversations: [...runtime.pool(profile).entries.values()].map(({ id, model, lastUsed, agent }) => ({ id, model, lastUsed, agent })) }
            if (name === "close-conversation") {
              if (!validConversationKey(payload.conversationId) || payload.agent && !/^[a-f0-9]{64}$/.test(payload.agent)) return { ok: false, message: "BROWSER_INVALID_CONVERSATION" }
              return { ok: await runtime.closeConversation(profile, payload.conversationId, payload.agent || ""), message: runtime.reuseConnectedTab ? "Local conversation closed; the connected website tab stays open. Website history is not deleted" : "Only the local tab is closed; website history is not deleted" }
            }
            if (name !== "refresh-models") return { ok: false, message: "Unknown browser action" }
            return { ok: true, models: modelRecords(await runtime.models(profile)), message: "Live browser model list refreshed" }
          } catch (error) { return { ok: false, message: safeFailure(error) } }
        },
        provider: siteId,
        // 'oauth' is the HOST's asynchronous browser-flow type, not a claim
        // that the website gives this plugin a Google OAuth client.
        methods: [{
          type: "oauth",
          label: `${mappingRequired ? "Open website setup (chat map missing)" : "Connect website"} · ${(site.id === "duckai" || site.id === "gemma") ? "Guest (no registration)" : "isolated browser"}`,
          authorize: () => runtime.authorize("browser")
        }, {
          type: "oauth", label: `Paste own site cookies · empty local field${mappingRequired ? " · session first, chat map pending" : ""}`,
          // Inline paste (owner rule): a prompting host asks this
          // method's prompts one at a time and passes the answers to
          // authorize(); Magpie passes inputs only when prompts are
          // declared (host.js authorize), so this declaration is what
          // makes the inline path reachable there. One password prompt
          // (typed unseen) carries the own-site cookie paste — plain
          // name=value, or the JSON export; the plugin validates it
          // before any launch. Hosts that pass nothing keep
          // the loopback helper-page flow. The value is never stored,
          // logged or echoed by the plugin; it transits the host's own
          // input channel in the inline path, which the plugin cannot
          // control — see AGENTS.md.
          prompts: [{
            key: "cookies",
            type: "password",
            message: (site.id === "infinall"
              ? "Paste your own selected-site cookie (Infinall refresh_token value alone, name=value, or JSON export)"
              : "Paste your own selected-site cookie (name=value, or the JSON export)")
              + ". One attempt: if the site then shows a consent/language screen, finish it in the browser window and reconnect; the paste is not stored",
            placeholder: site.id === "infinall" ? "refresh_token=... (or its value alone)" : "session=...",
            validate: (value) => cookiePastePromptError(value, site)
          }],
          authorize: (inputs) => runtime.authorize("cookie-paste", typeof inputs === "string" ? inputs : inputs?.cookies)
        }],
        async loader(getAuth) {
          return {
            apiKey: "local-browser-only", baseURL: DUMMY_BASE, maxRetries: 0,
            async fetch(input, init = {}) {
              const request = input instanceof Request ? input : null
              let url
              try { url = new URL(typeof input === "string" || input instanceof URL ? input : input.url) }
              catch { return Response.json({ error: { code: "BROWSER_ONLY_POLICY" } }, { status: 400 }) }
              if (url.origin !== new URL(DUMMY_BASE).origin || url.pathname !== "/v1/chat/completions" || (init.method || request?.method || "GET").toUpperCase() !== "POST") {
                return Response.json({ error: { code: "BROWSER_ONLY_POLICY", message: "Only the local browser chat bridge is available. No remote API fallback." } }, { status: 400 })
              }
              try {
                const liveAuth = await getAuth()
                const profile = profileOf(liveAuth, siteId)
                if (!profile) throw new Error("BROWSER_LOGIN_REQUIRED")
                const signal = init.signal ?? request?.signal
                const raw = await readBridgeBody(request, init.body, signal)
                let body
                try { body = JSON.parse(raw) } catch { throw new Error("INVALID_MESSAGES") }
                if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_MESSAGES")
                const headers = new Headers(init.headers ?? request?.headers)
                const scope = conversationScope(headers, body)
                const result = await runtime.chatTurn(profile, body, signal, scope)
                return responseFor(result.text, body.model, body.stream === true, result.conversationId, result.toolCall)
              } catch (error) {
                const code = safeFailure(error)
                // Surface only allowlisted diagnostic tags: the staged UI
                // wait (ui.mjs) and the runtime stage (runtime.mjs). Raw
                // browser text can contain selectors, URLs or page content
                // and is never returned. Untagged failures keep the generic
                // message, so no new detail leaks by default.
                const uiStage = /^BROWSER_UI_TIMEOUT: ([a-z0-9-]+)$/.exec(String(error?.message || ""))?.[1]
                const browserStage = typeof error?.browserStage === "string" && /^[a-z-]+$/.test(error.browserStage) ? error.browserStage : null
                const innerStage = typeof error?.innerStage === "string" && /^[a-z-]+$/.test(error.innerStage) ? error.innerStage : null
                const layoutDetail = typeof error?.layoutDetail === "string"
                  && /^(?:(?:composer|send|new-chat|model-trigger)=\d+ ?)+$|^(?:(?:composer|send|new-chat|model-trigger)=\d+ )*viewport=\d+x\d+$/.test(error.layoutDetail)
                  ? error.layoutDetail : null
                const snifferDetail = typeof error?.snifferDetail === "string"
                  && /^(?:ans=\d+ )?(?:busy=\d+ )?(?:err=\d+ )?(?:btns=[A-Za-z0-9_.\-|]{1,140})?$/.test(error.snifferDetail)
                  && error.snifferDetail.length <= 160
                  ? error.snifferDetail : null
                const stateDetail = typeof error?.stateDetail === "string"
                  && /^state=lane\d+\/\d+,gate\d+,entries\d+,warm\d+,uncertain\d+,guardSaturated[01],pages\d+$/.test(error.stateDetail)
                  ? error.stateDetail : null
                const detail = [uiStage, browserStage ? `stage ${browserStage}` : null,
                  innerStage && innerStage !== browserStage ? `inner ${innerStage}` : null,
                  error?.challengeWaiting ? "challenge-waiting" : null,
                  layoutDetail, snifferDetail, stateDetail].filter(Boolean).join(" ")
                return Response.json({ error: { code, message: `${code}${detail ? `: ${detail}` : ""}. Check the browser window and selector mapping; no automatic retry was sent.${GUIDANCE[code] ? ` ${GUIDANCE[code]}` : ""}`, type: "browser_bridge_error" } }, {
                  // Not 401: there is no API key here, and hosts render
                  // 401 as generic "API key is invalid", masking the
                  // precise code + guidance above (owner dsh AUTH).
                  status: code === "BROWSER_LOGIN_REQUIRED" ? 502 : code === "BROWSER_CANCELLED" ? 499 : code === "INVALID_MESSAGES" || code === "BROWSER_TEXT_ONLY" || code.startsWith("BROWSER_TOOL_") || code === "BROWSER_UNSUPPORTED_PARAMETER" || code === "BROWSER_INVALID_CONVERSATION" ? 400 : code.startsWith("BROWSER_CONVERSATION_") || code === "BROWSER_TURN_UNCERTAIN" || code === "BROWSER_CONTROL_OBSTRUCTED" || code === "BROWSER_SESSION_CAPACITY" ? 409 : 502
                })
              }
            }
          }
        }
      },
      provider: {
        id: siteId,
        async models(_provider, { auth } = {}) {
          const profile = profileOf(auth, siteId)
          if (!profile) return {}
          // No cross-account disk catalogue, hardcoded model names, or stale
          // executable list if the live UI is no longer readable.
          try { return modelRecords(await runtime.models(profile)) } catch { return {} }
        }
      },
    }
  }
}
