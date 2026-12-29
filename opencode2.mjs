// opencode2.mjs
//
// The OpenCode 2.x face of this package, verified against a real
// OpenCode 2.6.4 install (temp HOME, fixture model double, no live site):
//
// - The host loads exports["./server"] (this file), NOT exports["."],
//   and requires a default { id, setup } there; without it the whole
//   plugin fails to load. The root entry (opencode.mjs) carries only
//   the named V1/Magpie provider functions and no default, so Magpie's
//   loader calls every named export there instead.
// - Plain { id, setup } is accepted; Plugin.define from @opencode/plugin
//   is not required and local-path plugins do not get dependencies
//   installed, so this file must not import it.
// - Providers must use the native package
//   "@opencode/ai/providers/openai-compatible" with activation "enabled":
//   activation "auto" models list but `run` reports them unavailable, and
//   an "aisdk:" package is not dispatched through the session HTTP hooks.
//   Models stay empty until a connected account's live UI discovery
//   publishes them, so "enabled" never advertises an invented model.
// - Requests are intercepted in session.hook("http.request"): setting
//   event.response substitutes the local browser-bridge reply and no
//   network request is made to the .invalid base URL. The legacy
//   ctx.aisdk.hook("sdk") registration is kept only as a fallback for
//   hosts that classify the provider as an AI SDK package; it does not
//   fire for the native package in 2.6.4.
// - The host retries provider failures (observed attempts 2-6 with
//   backoff). A website turn must never be resent, so the "retry" hook
//   vetoes every retry for these providers. An event naming one of
//   these providers beside another (conflicting ownership) is partly
//   ours on every path, never purely foreign: http.request answers
//   the coded 502 provider-identity-conflict (dispatch_attempted:
//   null, automatic_retry: false), the retry hook still vetoes, the
//   title hook still answers locally, and the aisdk wrap still
//   claims the options with retries disabled and a conflict-refusing
//   fetch — no path falls through to a host retry or a real network
//   request to the .invalid dummy base, and none claims the turn
//   was not dispatched.
// - Title generation is answered locally (title hook result) and other
//   auxiliary kinds fail closed, compaction included: compaction is
//   host-local bookkeeping, never a website turn. Only an exact
//   "primary" http.request kind may dispatch; a missing, empty or
//   malformed kind is unproven and refuses exactly
//   (BROWSER_UNSUPPORTED_PARAMETER, inner_stage auxiliary-request,
//   request_kind_state missing/invalid/auxiliary,
//   dispatch_attempted:false) instead of failing open to a website
//   turn. No auxiliary request may pollute the site conversation, and
//   no compaction summary is invented or sent to the website on the
//   user's behalf; a host that needs one must produce it locally or
//   start a new session.
// - Conversation correlation is ported from V1 chat.headers into
//   session.hook("model.request"): session ID + hashed agent scope. A
//   present-but-invalid session/agent identity is forwarded as an F11
//   sentinel header the bridge refuses; it is never dropped into the
//   shared unscoped namespace where agents would merge.
// - Model identity is scoped (`ui2-…`, src/browser/model-identity.mjs;
//   `ui3-…` on account-bound routes, src/browser/host-accounts.mjs):
//   for the eight sites only scoped ids are advertised. A legacy `ui-…`
//   id migrates exactly once, and only when the record carries a
//   verifiable scope (site/mode/modality/provider + UI value) whose
//   legacy hash matches; anything else fails closed and is not listed.
// - Capability honesty is structured, never a name suffix: the
//   display name is the exact site label, and tool_call /
//   capabilities.tools / capabilities.toolcall carry the one
//   validated boolean (strict testedFlagsOf-valid, unexpired,
//   TTL-capped L4+ evidence, or a live owner opt-in for that exact
//   identity — risk acceptance, never a tier claim; a recorded
//   marker failure outranks an opt-in). The tools boolean follows
//   the same validated bases (raw tool_call or legacy {tier,marker}
//   evidence proves nothing), and a scoped ui2- id on one of the
//   eight sites is listed only with a scope that recomputes to it.
//   Website limits are unknown: limit is always 0/0 and
//   status/enabled are this face's own selectable-for-testing
//   values, never forwarded row claims.
// - Liveness is per provider, not only global: hooks registered
//   before a later setup step fails stay reachable in the host, so a
//   setup-failed (or disposed) provider's http.request, aisdk fetch,
//   authorize and auxiliary hooks all refuse exactly
//   (BROWSER_RUNTIME_CLOSED, inner_stage provider-setup-failed /
//   provider-disposed, dispatch_attempted:false) and never dispatch
//   a website turn, while healthy providers keep working. The guard
//   is rechecked immediately before the loader fetch is invoked, so
//   a dispose landing during loader construction cannot dispatch.
// - Transforms are replayed by the host on every reload, so model
//   refresh captures state in ONE provider transform and calls reload();
//   it never registers another transform. Account-specific inventories
//   carry sourceConnection so another account never sees them.
// - Provider models() throws coded discovery errors (never a silent
//   {}): refresh surfaces the precise code in the provider name and
//   the host log with the sanitized lastDiscoveryError shape, keeps
//   the previous inventory instead of silently emptying it, coalesces
//   credential-event bursts into at most one trailing discovery, and
//   never retries discovery automatically. A disconnect is the one
//   emptying path, and it carries a BROWSER_LOGIN_REQUIRED diagnostic.
//
// Magpie-specific usage/checkin/actions are not ported. The site
// provider's sequential host-tool marker bridge is carried by the
// intercepted OpenAI-compatible request and returned as the standard
// host tool-call response; OpenCode executes every local tool itself.

import { readFileSync } from "node:fs"
import {
  InfinallAuthPlugin, ArenaAuthPlugin, G4FPlugin, AskAIPlugin,
  DuckAIPlugin, GemmaPlugin, T3ChatPlugin, DeepSeekChatPlugin, projectModelRecords,
  accountSitePlugins
} from "./index.mjs"
import { AccountRegistryStore } from "./src/browser/accounts.mjs"
import { parseProviderRoute } from "./src/browser/host-accounts.mjs"

// Explicit eight, not the index namespace: index also exports helpers
// (defineBrowserProvider, buildInfo, banner) that are not providers.
const v1 = { InfinallAuthPlugin, ArenaAuthPlugin, G4FPlugin, AskAIPlugin, DuckAIPlugin, GemmaPlugin, T3ChatPlugin, DeepSeekChatPlugin }
import { digest, validConversationKey, stripScopeHeaders, setScopeHeader, CONVERSATION_HEADER, AGENT_HEADER } from "./src/browser/conversations.mjs"

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))

// Closed allowlist (AGENTS.md): exactly these eight site providers.
const SITE_IDS = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
const NATIVE_PACKAGE = "@opencode/ai/providers/openai-compatible"
// Bridge errors where a human step in the open browser window unblocks
// the same session; these raise the non-blocking session form.
const HUMAN_NEEDED_CODES = new Set([
  "BROWSER_STALL_PAUSED_RESUMABLE", "BROWSER_SESSION_EXPIRED",
  "BROWSER_CAPTCHA_REQUIRED", "BROWSER_SEND_DISABLED",
  "BROWSER_LOGIN_REQUIRED", "BROWSER_CONTROL_OBSTRUCTED"
])

// A key the SDK is built with. The account's real one is swapped in per
// request by wrapFetch, so a key read when the SDK was made can never go
// out after the account changed.
const PLACEHOLDER = "opencode2-v1-key"

// Cross-provider claim registries (H81-14/H81-15). A host that
// fires every provider's hook for one event hands the SAME event /
// options object to each hook, so ownership claims must be shared
// across provider instances, not kept per provider: an unnamed
// http.request event is claimed by the first hook that handles it
// (later hooks await that handling instead of dispatching the
// turn again to another site), and an aisdk options object keeps
// its pre-wrap fetch/apiKey/maxRetries so a later event naming a
// foreign provider can restore them instead of leaving the foreign
// turn wrapped in a MaxRouter loader dispatch. WeakMaps: entries
// die with the event/options object the host owns.
const httpEventClaims = new WeakMap()
const aisdkOriginals = new WeakMap()
// H86-1: which live provider instance made an aisdk claim. The
// claim marker names only the authID, so a disposed setup's claim
// looked identical to a fresh setup of the same provider and the
// live provider never re-wrapped: every turn hit the dead
// instance's provider-disposed refusal. The record carries the
// claiming instance's liveness check; a claim whose instance is
// no longer live is takeover-eligible exactly like ":closed".
const aisdkClaimOwners = new WeakMap()

const record = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {})
const int = (n, fallback = 0) => {
  const v = Math.trunc(Number(n))
  return Number.isFinite(v) && v >= 0 ? v : fallback
}
const strings = (v) =>
  Object.fromEntries(Object.entries(record(v)).filter(([, s]) => typeof s === "string"))
const json = (v) => {
  try {
    return JSON.parse(JSON.stringify(v ?? null))
  } catch {
    return null
  }
}

// Convert the live website model catalogue to OpenCode's provider model
// contract, through the shared strict capability/identity projection
// in index.mjs (projectModelRecords): scoped ui2- ids only for the
// eight and only with a recomputing scope, legacy migrated once with
// verifiable scope, exact site-label name (hash in id only;
// capability state structured), tools only on validated L4+ tested
// flags or a live exact-identity owner opt-in. OpenCode remains executor of
// every local tool.
export function modelsFrom(list, providerID, now = Date.now(), expectedAccountId = null) {
  return projectModelRecords(list, providerID, now, expectedAccountId).map((entry) => ({
    id: entry.id,
    modelID: entry.id,
    providerID,
    name: entry.name,
    // Every spelling a host reads carries the same validated
    // boolean explicitly: flat tool_call, capabilities.tools and
    // capabilities.toolcall. (Magpie 0.1.6914's gateway still
    // shows tool_call:true: its host summary drops toolcall — a
    // host limitation, not a MaxRouter claim.) True only on
    // validated L4+ flags or a live labelled owner opt-in, via
    // the shared projection above.
    tool_call: entry.tool_call === true,
    capabilities: {
      tools: entry.tool_call === true,
      toolcall: entry.tool_call === true,
      input: ["text"],
      output: ["text"]
    },
    variants: [],
    time: { released: 0 },
    cost: [],
    // Untested models stay active/enabled: a model the host will not
    // let the user select can never be tested. These are this face's
    // own values; a row's status/enabled claim is never forwarded
    // (the projection strips it), and no other status value is
    // invented before the 2.x host schema is verified for it.
    status: "active",
    enabled: true,
    // Website limits are unknown and never invented or forwarded from
    // a row: 0 is accepted by the real host (verified 2.6.4) and means
    // "unknown" here, not a verified context/output limit.
    limit: { context: 0, output: 0 }
  }))
}

// The V1/Magpie provider functions in a module: every function export
// and every {server} object, ignoring a V2 default {id, setup} (the
// dual-entrypoint shape the real 2.x host loads from ./server). A
// default {server} with no named functions is the single V1 plugin.
export function pluginsOf(mod) {
  const out = []
  for (const [key, value] of Object.entries(mod ?? {})) {
    if (key === "default") continue
    const fn =
      typeof value === "function"
        ? value
        : value && typeof value === "object" && typeof value.server === "function"
          ? value.server
          : null
    if (fn && !out.includes(fn)) out.push(fn)
  }
  if (!out.length && typeof mod?.default?.server === "function") out.push(mod.default.server)
  return out
}

// Linear trailing-slash trim (no regex): base URLs are library input, and a
// /\/+$/ replace is polynomial on long slash runs (CodeQL js/polynomial-redos).
const trimTrailingSlashes = (value) => {
  let end = value.length
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1
  return end === value.length ? value : value.slice(0, end)
}

const urlOf = (input) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? String(input))

// A loader fetch that resolves to anything but a real Response (or
// throws once invoked) has an unknown dispatch state: the turn may
// already have been sent to the website. Substituting this coded
// failure keeps event.response always set — an unset response would
// let the host dispatch a real network request to the .invalid dummy
// base with our scope headers attached — and never claims the
// message was not sent, so nobody resends it automatically.
const bridgeDispatchUnknown = (detail) => Response.json(
  { error: { code: "BROWSER_OPERATION_FAILED",
    message: `The local browser bridge ${detail}; the message may already have been sent to the website, so do not resend it automatically. No network fallback was used.`,
    // Unknown stays unknown (null), never false: a host reading
    // dispatch_attempted:false as "never sent" would resend a turn
    // the website may already have received.
    dispatch_attempted: null, dispatch_state: "uncertain",
    automatic_retry: false, inner_stage: "loader-fetch",
    next_step: "inspect the website tab to see whether the turn landed; do not resend this turn automatically" } },
  { status: 502 })

// An http.request event naming this provider beside another provider
// has unprovable ownership (H73-1): treating it as purely foreign and
// returning with event.response unset let the host dispatch a real
// network request to the .invalid dummy base. Substitute a coded 502
// instead. Dispatch state is unknown, never false: another provider's
// hook may already have dispatched the turn, so nobody may resend it
// automatically. The conflicting provider IDs are never echoed.
const providerConflictResponse = () => Response.json(
  { error: { code: "BROWSER_OPERATION_FAILED",
    message: "The request names this MaxRouter provider beside another provider, so ownership cannot be proven; the message may already have been sent, so do not resend it automatically. No network fallback was used.",
    dispatch_attempted: null, dispatch_state: "uncertain",
    automatic_retry: false, inner_stage: "provider-identity-conflict",
    next_step: "send a new prompt naming exactly one provider; do not resend this turn automatically" } },
  { status: 502 })

// A provider that failed setup partway (hooks already registered in
// the host stay reachable) or has been disposed must never dispatch
// a website turn through any retained callback. The refusal is
// exact and dispatch_attempted:false is proven, not assumed: every
// caller checks liveness before the loader fetch is invoked, and
// localFetch rechecks immediately before invoking it, so a dispose
// landing during loader construction still cannot dispatch. Once
// the loader fetch has been invoked, failures go through
// bridgeDispatchUnknown above (dispatch_attempted:null), never here.
const closedProviderError = (stage) => ({
  code: "BROWSER_RUNTIME_CLOSED",
  message: stage === "provider-setup-failed"
    ? "This MaxRouter provider failed to set up, so it is not live; no browser message was sent and no network fallback was used."
    : "The MaxRouter plugin is disposed; no browser message was sent and no network fallback was used.",
  dispatch_attempted: false, automatic_retry: false,
  inner_stage: stage,
  next_step: stage === "provider-setup-failed"
    ? "check the host log for the setup failure, fix the local configuration and restart the host; this turn was not sent"
    : "restart the host or re-enable the plugin, then send a new prompt; this turn was not sent"
})
const closedProviderResponse = (stage) =>
  Response.json({ error: closedProviderError(stage) }, { status: 502 })
const closedProviderThrow = (stage) => {
  const error = new Error(
    `BROWSER_RUNTIME_CLOSED: ${closedProviderError(stage).message}`)
  error.code = "BROWSER_RUNTIME_CLOSED"
  error.innerStage = stage
  error.dispatchAttempted = false
  error.nextStep = closedProviderError(stage).next_step
  throw error
}

// wrapFetch sends a request built from the provider's settings the way 1.x
// would have sent it: the loader's base URL in place of the configured one,
// the account's own key in place of the placeholder, the loader's headers
// added, through the loader's fetch.
export function wrapFetch(next, base, options) {
  return async (input, init = {}) => {
    // A pre-aborted caller never dispatches, even while the loader
    // options are still being read.
    const callerSignal = init.signal
      ?? (input instanceof Request ? input.signal : undefined)
    callerSignal?.throwIfAborted()
    const o = await options()
    callerSignal?.throwIfAborted()
    let url = urlOf(input)
    const from = trimTrailingSlashes(String(base ?? ""))
    const to = o.baseURL ? trimTrailingSlashes(String(o.baseURL)) : ""
    // Path-boundary match only: a sibling prefix (…/v1evil) is not rewritten.
    if (from && to && from !== to && (url === from || url.startsWith(`${from}/`) || url.startsWith(`${from}?`) || url.startsWith(`${from}#`)))
      url = to + url.slice(from.length)
    const req = input instanceof Request ? input : null
    const headers = new Headers(init.headers ?? req?.headers ?? undefined)
    for (const [k, v] of [...headers.entries()]) {
      if (!v.includes(PLACEHOLDER)) continue
      if (o.key) headers.set(k, v.replaceAll(PLACEHOLDER, o.key))
      else headers.delete(k)
    }
    for (const [k, v] of Object.entries(strings(o.headers))) headers.set(k, v)
    // Browser-only even if a loader is missing/broken. Never fall back to the
    // SDK's network fetch (or global fetch) for an upstream-looking request.
    if (typeof o.fetch !== "function") return Response.json({ error: { code: "BROWSER_ONLY_POLICY", message: "The local browser bridge is unavailable; no browser message was sent and no network fallback was used.", dispatch_attempted: false, automatic_retry: false, inner_stage: "bridge-unavailable", next_step: "reconnect the site in the host or restart the host, then send a new prompt; this turn was not sent" } }, { status: 400 })
    // Build the handed-off request first: a construction failure is
    // pre-dispatch and stays raw/precise, while any throw from the
    // loader fetch itself is post-hand-off — the turn may already
    // have been sent, so it becomes the coded 502 dispatch-unknown
    // failure instead of a raw throw a host could retry as a
    // network error (duplicate send). The raw loader error text is
    // never echoed. A caller abort still rejects as an abort: the
    // caller cancelled a request it knows was in flight.
    const handedOff = req
      // Forward Request streams to the bounded local reader, not req.text().
      // Reuse the original body stream directly: cloning a Request can tee
      // it in some runtimes and prevent cancellation reaching its producer.
      // Preserve the init overrides rather than silently dropping them.
      ? [new Request(url, {
        ...init, method: init.method ?? req.method, headers,
        body: init.body === undefined ? req.body : init.body,
        signal: init.signal ?? req.signal, duplex: "half"
      })]
      : [url, { ...init, headers }]
    let result
    try { result = await o.fetch(...handedOff) }
    catch (error) {
      if (callerSignal?.aborted && error?.name === "AbortError")
        throw error
      return bridgeDispatchUnknown("failed after the request was handed to it")
    }
    // A non-Response resolution is a broken loader, not a reply the
    // SDK may interpret (or retry) as a network result.
    return result instanceof Response
      ? result
      : bridgeDispatchUnknown("returned an invalid response")
  }
}

// ---- one plugin ---------------------------------------------------------

// Plugin options from opencode.json(c) ({package, options} form) reach
// ctx.options. Accept either a per-site map ({duckai: {...}, ...}) or
// one flat browser-options object applied to every site. The shape is
// validated here, before any provider is built: a mistyped options
// value (a string, an array, a per-site non-object, or a non-boolean
// existingBrowser) must fail precisely instead of being coerced to {}
// and silently taking the default existing-browser mode when the user
// meant to opt into isolation. The error names the field only; the
// configured value (which could be a path or secret) is never echoed.
// Remaining field validation stays with the provider's own option
// validation, failing closed.
const invalidOptionsField = (field, requirement) => {
  throw new Error(
    `INVALID_BROWSER_OPTIONS: plugin options field "${field}" ${requirement}; ` +
    "the configured value is not shown")
}
const checkExistingBrowser = (value, field) => {
  if (value !== undefined && typeof value !== "boolean")
    invalidOptionsField(field,
      "must be exactly true or false (absent or true uses a tab in " +
      "your already-open Chrome/Edge; false explicitly opts into " +
      "the isolated browser profile)")
}
export function optionsFor(authID, options) {
  // Absent options are the documented default; anything present must
  // be a plain options object.
  if (options === undefined || options === null) return {}
  if (typeof options !== "object" || Array.isArray(options))
    invalidOptionsField("options", "must be an options object")
  const opts = options
  checkExistingBrowser(opts.existingBrowser, "options.existingBrowser")
  for (const siteId of SITE_IDS) {
    const perSite = opts[siteId]
    if (perSite === undefined) continue
    if (!perSite || typeof perSite !== "object" || Array.isArray(perSite))
      invalidOptionsField(`options.${siteId}`,
        "must be an options object for that site")
    checkExistingBrowser(perSite.existingBrowser,
      `options.${siteId}.existingBrowser`)
  }
  const keys = Object.keys(opts)
  if (!keys.some((k) => SITE_IDS.includes(k))) return opts
  // Mixed shape: flat keys are shared defaults for every site, the
  // per-site map overrides them for its site only. Returning the
  // whole object made every provider refuse the site-id keys as
  // unknown options, so one mixed config failed all eight sites.
  const shared = Object.fromEntries(
    Object.entries(opts).filter(([k]) => !SITE_IDS.includes(k)))
  return { ...shared, ...record(opts[authID]) }
}

// Per-provider liveness: `live` is the whole-plugin flag, `state` is
// this provider's own. Any throw after partial registration (the
// host keeps the hooks/methods already registered) marks this
// provider setup-failed so every retained callback refuses exactly
// instead of dispatching; dispose marks it disposed the same way.
// Healthy sibling providers are unaffected.
async function setupPlugin(ctx, fn, live, options, accountId = null) {
  const state = { active: true, closedStage: null }
  try {
    return await setupPluginInner(ctx, fn, live, options, accountId, state)
  } catch (error) {
    state.active = false
    state.closedStage = "provider-setup-failed"
    throw error
  }
}

async function setupPluginInner(ctx, fn, live, options, accountId, state) {
  const isLive = () => live.on && state.active
  const closedStage = () => state.closedStage ?? "provider-disposed"
  const directory = ctx.location?.directory ?? process.cwd()
  const project = ctx.location?.project ?? { directory, canonical: directory }

  const hooks =
    (await fn(
      // Real location/project from the host; client/serverUrl/$ are V1
      // host objects this plugin never uses, so they stay undefined
      // rather than fabricated stand-ins.
      { client: undefined, directory, worktree: directory, project, serverUrl: undefined, $: undefined },
      options
    )) ?? {}
  // Empty hooks are the account-gated "registers nothing" answer (a
  // disabled/absent slot 1 legacy entry, an absent slot 2-5 entry):
  // skip it cleanly instead of counting a setup failure. A hooks
  // object with keys but no auth identity still fails below.
  if (hooks && typeof hooks === "object" && !Array.isArray(hooks)
    && Object.keys(hooks).length === 0)
    return null

  // The plugin registers its provider through config(); 2.x hands that
  // config back so the provider can be transformed.
  const cfg = { provider: {} }
  // A broken provider config must surface, not register as "no models".
  await hooks.config?.(cfg)

  const auth = hooks.auth
  const authID = auth?.provider ? String(auth.provider) : undefined
  // Fail closed: a provider with no auth identity or no sign-in method
  // registers nothing usable; that is a setup failure, not an empty
  // plugin the user discovers later in the model picker.
  if (!authID || !Array.isArray(auth.methods) || !auth.methods.length)
    throw new Error("browser provider registered no auth provider/methods")
  const providers = record(cfg.provider)
  const provider = record(providers[authID])
  const baseURL = provider.api ?? provider.options?.baseURL ?? hooks.provider?.baseURL
  const providerName = String(provider.name ?? authID)

  // ---- sign-in methods --------------------------------------------------
  // Declarative registration verified on 2.6.4: editor.update(id, cb)
  // creates/names the integration; editor.method.update registers each
  // method. The authorize callback shape below is what `auth login`
  // drove successfully (auto mode, credential stored, models listed).

  await ctx.integration.transform((editor) => {
    editor.update(authID, (integration) => { integration.name = providerName })
    let keyed = false
    auth.methods.forEach((m, i) => {
      if (!m) return
      const label = String(m.label ?? authID)
      // A paste-style method needs no authorize(): 2.x registers it as a
      // plain key the user pastes in.
      if (m.type === "api" && typeof m.authorize !== "function") {
        if (keyed) return
        keyed = true
        editor.method.update({
          integrationID: authID,
          method: { type: "key", label, ...(m.placeholder ? { placeholder: String(m.placeholder) } : {}) }
        })
        return
      }
      if (typeof m.authorize !== "function") return
      editor.method.update({
        integrationID: authID,
        // Forward host prompts (the masked cookie paste) so inline entry
        // works wherever the 2.x host supports prompts; hosts that ignore
        // the field keep the helper-page fallback inside authorize().
        method: { id: `v1-${i}`, type: "oauth", label, ...(Array.isArray(m.prompts) && m.prompts.length ? { prompts: m.prompts } : {}) },
        async authorize(answer) {
            // A setup-failed/disposed provider's registered method
            // must not start a sign-in (browser launch included).
            if (!isLive()) closedProviderThrow(closedStage())
            const inputs = Object.fromEntries(
              Object.entries(record(answer)).map(([k, v]) => [k, String(v)])
            )
            const r = await m.authorize(inputs)
            // H73-6: dispose landing while authorize ran must not
            // mint a stored credential for a dead provider.
            if (!isLive()) closedProviderThrow(closedStage())
            if (m.type === "api") {
              return {
                url: "",
                instructions: "",
                mode: "auto",
                callback: Promise.resolve().then(() => {
                  if (!isLive()) closedProviderThrow(closedStage())
                  return credentialOf(`v1-${i}`, r)
                })
              }
            }
            if (r?.method === "code")
              return {
                url: String(r.url ?? ""),
                instructions: String(r.instructions ?? ""),
                mode: "code",
                callback: async (code) => {
                  if (!isLive()) closedProviderThrow(closedStage())
                  const res = await r.callback(code)
                  if (!isLive()) closedProviderThrow(closedStage())
                  return credentialOf(`v1-${i}`, res)
                }
              }
            const callback = Promise.resolve()
              .then(() => {
                if (!isLive()) closedProviderThrow(closedStage())
                return r.callback()
              })
              .then((res) => {
                if (!isLive()) closedProviderThrow(closedStage())
                return credentialOf(`v1-${i}`, res)
              })
            callback.catch(() => {})
            return {
              url: String(r?.url ?? ""),
              instructions: String(r?.instructions ?? ""),
              mode: "auto",
              callback
            }
          }
      })
    })
  })

  // ---- the provider -----------------------------------------------------
  // One transform captures mutable inventory state; refresh updates the
  // capture and calls reload() (the host replays transforms). Registering
  // a new transform per refresh would accumulate stale inventories.

  // Raw catalogue rows are retained beside the projection: L4/opt-in
  // evidence expires on its own clock, so every transform replay
  // re-projects from the raw rows at the current instant instead of
  // serving the tool_call boolean frozen at discovery time. An
  // expiry timer reloads the inventory when the earliest evidence
  // lapses, even with no credential event or manual refresh.
  const inventory = {
    raw: provider.models ?? {},
    models: modelsFrom(provider.models ?? {}, authID, Date.now(), accountId),
    sourceConnection: undefined,
    // Sanitized {code, site, operation:"models", at, automaticRetry:false}
    // for the last failed discovery, or null. Shown in the provider
    // name (the user-visible channel) and the host log; cleared by the
    // next successful discovery. Never a raw error message.
    lastDiscoveryError: null
  }
  const info = {
    id: authID,
    integrationID: authID,
    name: providerName,
    activation: "enabled",
    package: NATIVE_PACKAGE,
    ...(baseURL ? { settings: { baseURL: String(baseURL) } } : {})
  }
  const reprojectInventory = (now = Date.now()) => {
    inventory.models = modelsFrom(inventory.raw, authID, now, accountId)
    return inventory.models
  }
  await ctx.provider.transform((editor) => {
    editor.add({
      info: inventory.lastDiscoveryError
        ? { ...info, name: `${providerName} · model discovery failed: ${inventory.lastDiscoveryError.code}` }
        : info,
      models: reprojectInventory(),
      ...(inventory.sourceConnection ? { sourceConnection: inventory.sourceConnection } : {})
    })
  })

  // ---- requests ---------------------------------------------------------

  // The loader's options for the account signed in now, read again when the
  // account changes.
  let loaded = null
  const getAuth = async () => {
    const active = await ctx.integration.connection.active(authID).catch?.(() => undefined)
    if (!active) return undefined
    // Real 2.6.4: active() returns only a credential reference
    // ({type:"credential", id, label, method}); the credential value
    // (with our metadata.v1 profile reference) comes from resolve().
    // Reading metadata/access off active() silently yields no profile,
    // so models never publish and every request looks signed out.
    let c = active
    if (active.type === "credential" && typeof ctx.integration.connection.resolve === "function")
      c = await ctx.integration.connection.resolve(active).catch?.(() => undefined)
    if (!c) return undefined
    if (c.type === "key") return { type: "api", key: c.key }
    const meta = record(c.metadata).v1
    if (meta && typeof meta === "object") return meta
    return {
      type: "oauth",
      access: c.access,
      refresh: c.refresh,
      expires: c.expires
    }
  }

  const loaderOptions = async () => {
    const a = await getAuth()
    if (!a) return typeof auth?.loader === "function" ? record(await auth.loader(getAuth)) : {}
    // Q4: the loader is bound to one profile/account; a fingerprint
    // blind to profileId/accountId served the previous account's
    // loader after a switch that kept the same token shape.
    const fp = JSON.stringify([a.type, a.access ?? a.key ?? "", a.refresh ?? "",
      a.profileId ?? a.profile ?? null, a.accountId ?? null,
      a.siteId ?? a.site ?? null, a.slot ?? null, a.id ?? null])
    if (loaded?.fp !== fp) {
      const p = Promise.resolve()
        .then(() => auth.loader(getAuth, { id: authID, name: authID, models: provider.models ?? {} }))
        .then((o) => record(o))
      loaded = { fp, p }
      p.catch(() => {
        if (loaded?.fp === fp) loaded = null
      })
    }
    return loaded.p
  }

  const localFetch = async (request) => {
    if (!isLive()) return closedProviderResponse(closedStage())
    // loaderOptions() only builds the loader; it never sends a turn,
    // so a throw there is still proven pre-dispatch (the hook catch
    // below says so). Once opts.fetch is invoked the dispatch state
    // is unknown on any failure, and only a real Response may be
    // substituted for event.response.
    const opts = await loaderOptions()
    // Recheck immediately before invoking the loader fetch: a
    // dispose (or a sibling-triggered teardown) landing while the
    // loader was building must not let this turn dispatch.
    if (!isLive()) return closedProviderResponse(closedStage())
    if (typeof opts.fetch !== "function")
      return Response.json({ error: { code: "BROWSER_ONLY_POLICY", message: "The local browser bridge is unavailable; no browser message was sent and no network fallback was used.", dispatch_attempted: false, automatic_retry: false, inner_stage: "bridge-unavailable", next_step: "reconnect the site in the host or restart the host, then send a new prompt; this turn was not sent" } }, { status: 400 })
    let result
    try {
      result = await opts.fetch(request)
    } catch {
      return bridgeDispatchUnknown("failed after the request was handed to it")
    }
    return result instanceof Response
      ? result
      : bridgeDispatchUnknown("returned an invalid response")
  }

  // The aisdk fallback path gets the same liveness guard as
  // http.request: wrapFetch reads options per request, and the
  // fetch it then invokes rechecks liveness at invocation time, so
  // a setup-failed/disposed provider's retained sdk callback can
  // never dispatch (and never falls back to network fetch either).
  const guardedLoaderOptions = async () => {
    if (!isLive())
      return { fetch: async () => closedProviderResponse(closedStage()) }
    const opts = await loaderOptions()
    if (typeof opts.fetch !== "function") return opts
    const innerFetch = opts.fetch
    return {
      ...opts,
      fetch: async (...args) => isLive()
        ? innerFetch(...args)
        : closedProviderResponse(closedStage())
    }
  }

  // Hooks are registered with a providerID filter; if a host event
  // nevertheless names another provider, it is not ours to answer,
  // veto, title or scope — eight unfiltered hooks would otherwise
  // overwrite each other (and foreign providers' retries/titles).
  const namedProviders = (event) =>
    [event?.providerID, event?.model?.providerID]
      .filter((value) => typeof value === "string" && value)
  const foreignEvent = (event) =>
    namedProviders(event).some((value) => value !== authID)
  // Conflicting ownership (H73-1/H77-1): the event names this
  // provider beside another, so it is partly ours on EVERY path —
  // http.request, retry, title and the aisdk wrap alike. Treating a
  // conflict as purely foreign on any one path let that path fall
  // through to the host default: a retry of a turn another hook may
  // already have dispatched, a network title request to the .invalid
  // dummy base, or an unwrapped SDK fetch with retries enabled.
  // Only a purely foreign event (this provider not named) is another
  // provider's to answer, veto, title or wrap.
  const conflictEvent = (event) => {
    const named = namedProviders(event)
    return named.includes(authID)
      && named.some((value) => value !== authID)
  }
  // A named sibling MaxRouter provider (another of the eight sites or
  // an account route) owns its event: its own hook sets the scope
  // identity, so this hook must not touch the event at all. Only a
  // provider outside this plugin is truly foreign.
  const siblingEvent = (event) => {
    const named = namedProviders(event)
    return named.length > 0 && !named.includes(authID)
      && named.every((value) => parseProviderRoute(value) !== null)
  }

  // Primary dispatch path (native package): substitute the bridge reply.
  // Only an exact "primary" kind (the agent loop) may become a website
  // turn. Every auxiliary kind fails closed — compaction included:
  // compaction is host-local bookkeeping, so it is never sent to the
  // website, never pollutes the site conversation, and no summary is
  // invented for it. A missing, empty or malformed kind cannot prove
  // the request is primary, so it fails closed the same way instead
  // of falling through to the loader fetch (H57-5).
  const httpRequestOnce = async (event) => {
    // Conflicting ownership first (H73-1): an event naming this
    // provider beside another is partly ours, so it must never fall
    // through unset to a real .invalid network dispatch. Only a
    // purely foreign event is another provider's to answer.
    if (conflictEvent(event)) {
      event.response = providerConflictResponse()
      return
    }
    if (foreignEvent(event)) return
    if (!isLive()) {
      // Setup-failed or disposed: substitute the exact coded
      // failure. Returning without a response would let the host
      // dispatch a real network request to the .invalid dummy base
      // with our scope headers attached.
      event.response = closedProviderResponse(closedStage())
      return
    }
    if (event.kind !== "primary") {
      // Classify without echoing the raw value: only a bounded safe
      // token is named, anything else is reported by state alone
      // (missing vs invalid), so a hostile or secret-bearing kind can
      // never ride into the error, the monitor or the host log.
      const kind = event.kind
      const safeKind = typeof kind === "string"
        && /^[a-z][a-z0-9-]{0,63}$/.test(kind) ? kind : null
      const kindState = safeKind ? "auxiliary"
        : kind === undefined || kind === null || kind === ""
          || kind === 0 || kind === false
          || (typeof kind === "number" && Number.isNaN(kind))
          ? "missing" : "invalid"
      event.response = Response.json(
        { error: { code: "BROWSER_UNSUPPORTED_PARAMETER", message: kind === "compaction"
          ? "Compaction is host-local and is not sent to the website; no browser message was sent. Summarize locally or start a new session; the website conversation is unchanged."
          : safeKind
            ? `Auxiliary ${safeKind} requests are not sent to the website; no browser message was sent.`
            : `The request kind is ${kindState}, so this request cannot be proven to be a primary chat turn; no browser message was sent.`,
          dispatch_attempted: false, automatic_retry: false,
          inner_stage: "auxiliary-request",
          request_kind: safeKind, request_kind_state: kindState,
          next_step: kind === "compaction"
            ? "summarize locally or start a new session; the website conversation is unchanged"
            : safeKind
              ? "send the prompt as a primary request; auxiliary kinds never become website turns"
              : "send the prompt as an explicit primary request from the agent loop; unclassified requests never become website turns" } },
        { status: 400 }
      )
      return
    }
    try {
      const result = await localFetch(event.request)
      // Boundary guard: event.response is never left unset or set to
      // a non-Response, whatever a future loader path returns.
      event.response = result instanceof Response
        ? result
        : bridgeDispatchUnknown("returned an invalid response")
    } catch {
      // localFetch converts every post-invocation failure itself, so
      // a throw reaching here is proven pre-dispatch (loader build).
      // It must still substitute a response: returning unset would
      // let the host dispatch a real network request to the .invalid
      // dummy base with scope headers attached.
      event.response = Response.json(
        { error: { code: "BROWSER_OPERATION_FAILED", message: "The local browser bridge failed before dispatch; no browser message was sent and no network fallback was used.", dispatch_attempted: false, automatic_retry: false, inner_stage: "loader-build", next_step: "check the host log and the site connection, then send a new prompt; this turn was not sent" } },
        { status: 502 })
      return
    }
    // Human-needed surface (verified 2.6.4): a session form is the
    // host's non-blocking prompt. On a stall-class bridge error, ask
    // the human to act in the open browser window, then send again in
    // the same session. A validated checkpoint UUID from the bridge
    // error is surfaced in the form so the paused task is identifiable;
    // anything else in the body is never echoed. Best-effort only: form
    // failure never masks the precise error code, and answering the
    // form never resends a turn.
    if (event.response?.status >= 400 && typeof ctx.session.form?.create === "function") {
      try {
        // H37-10: bounded read — an unbounded/hanging error body must
        // not hang the hook; only the coded prefix is needed.
        const text = await (async () => {
          const body = event.response.clone().body
          if (!body?.getReader) return ""
          const reader = body.getReader()
          const chunks = []; let total = 0
          try {
            while (total < 65536) {
              const { done, value } = await Promise.race([
                reader.read(),
                new Promise((r) => setTimeout(() => r({ done: true }), 3_000))])
              if (done) break
              chunks.push(value); total += value.byteLength
            }
          } finally { try { await reader.cancel() } catch {} }
          return new TextDecoder().decode(
            Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, 65536))
        })()
        let code = null, checkpointId = null
        try {
          const parsed = JSON.parse(text)?.error
          if (typeof parsed?.code === "string") code = parsed.code
          if (typeof parsed?.checkpoint_id === "string" &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(parsed.checkpoint_id))
            checkpointId = parsed.checkpoint_id
        } catch {}
        code ??= /BROWSER_(STALL_PAUSED_RESUMABLE|SESSION_EXPIRED|CAPTCHA_REQUIRED|SEND_DISABLED|LOGIN_REQUIRED|CONTROL_OBSTRUCTED)/.exec(text)?.[0] ?? null
        if (HUMAN_NEEDED_CODES.has(code)) {
          const checkpoint = checkpointId ? ` Paused at checkpoint ${checkpointId}; it resumes exactly where it stopped.` : ""
          await Promise.race([
            ctx.session.form.create({
              sessionID: event.sessionID,
              title: `${providerName}: action needed in the browser window`,
              fields: [{
                key: "done", type: "boolean",
                label: (code === "BROWSER_CAPTCHA_REQUIRED" || code === "BROWSER_STALL_PAUSED_RESUMABLE"
                  ? "I solved the challenge in the open browser window; I will send again in this session"
                  : "I finished the step in the open browser window; I will send again in this session") + checkpoint
              }]
            }),
            new Promise((r) => setTimeout(r, 3_000))
          ])
        }
      } catch {}
    }
  }

  // One event, one handling (H81-14): a host that fires every
  // provider's http.request hook for one event dispatched an
  // unnamed primary turn through EVERY live provider — the same
  // prompt sent to several websites, last response winning. The
  // first hook to handle an event claims it synchronously (before
  // any await, so concurrent hook fires cannot both dispatch);
  // later hooks await that handling and never dispatch again.
  // A claim that provably dispatched nothing ("closed" from a
  // setup-failed/disposed provider, "refused" auxiliary kind) may
  // be taken over by a live provider, mirroring the aisdk claim:
  // a dead hook never blocks a healthy sibling. An event later
  // naming exactly one provider after a sibling already
  // dispatched it unnamed is never dispatched a second time and
  // never answered with the sibling's reply: it gets the coded
  // provider-identity-conflict 502 (dispatch_attempted:null).
  // A sibling-named event is its owner's, untouched here; a
  // truly foreign event after a no-dispatch claim clears that
  // claim's refusal so the foreign provider can answer, and
  // after a dispatch claim it gets the conflict refusal instead
  // of the wrong site's answer.
  const httpRequest = async (event) => {
    if (!event || typeof event !== "object")
      return httpRequestOnce(event)
    const claim = httpEventClaims.get(event)
    let named
    try { named = namedProviders(event) } catch (error) {
      // Identity unprovable: an existing claim's handling stands;
      // otherwise let the hook catch substitute the coded 502.
      if (claim) { await claim.promise; return }
      throw error
    }
    const namedOwn = named.includes(authID)
    const conflict = namedOwn && named.some((value) => value !== authID)
    const sibling = named.length > 0 && !namedOwn
      && named.every((value) => parseProviderRoute(value) !== null)
    if (sibling) return
    const foreign = named.length > 0 && !namedOwn
    if (claim) {
      const takeover = (claim.state === "closed"
          || claim.state === "refused")
        && !foreign && !conflict && isLive()
      if (!takeover) {
        await claim.promise
        if (conflict
            || (namedOwn && claim.owner !== authID
              && claim.state === "dispatch")
            || (foreign && claim.state === "dispatch")) {
          event.response = providerConflictResponse()
          httpEventClaims.set(event, { owner: authID,
            state: "conflict", promise: Promise.resolve() })
        } else if (foreign && (claim.state === "closed"
            || claim.state === "refused")) {
          // Nothing was dispatched: our refusal must not block
          // the foreign provider this event actually names.
          httpEventClaims.delete(event)
          event.response = undefined
        }
        return
      }
      // H86-1 takeover race: reserve the takeover claim
      // SYNCHRONOUSLY, before awaiting the old claim. Awaiting
      // first let two live siblings both pass the takeover check
      // on the same refused/closed claim and both dispatch the
      // one turn to two websites. The reserved claim is visible
      // to every concurrent hook at once; they await it and
      // never dispatch again. The old handling still settles
      // before this one runs, so responses never interleave.
      const state = conflict ? "conflict"
        : !isLive() ? "closed"
        : event.kind !== "primary" ? "refused" : "dispatch"
      const next = { owner: authID, state, promise: null }
      httpEventClaims.set(event, next)
      const previous = claim.promise
      next.promise = (async () => {
        await previous
        await httpRequestOnce(event)
      })()
      await next.promise
      return
    } else if (foreign) {
      return
    }
    const state = conflict ? "conflict"
      : !isLive() ? "closed"
      : event.kind !== "primary" ? "refused" : "dispatch"
    const next = { owner: authID, state, promise: null }
    httpEventClaims.set(event, next)
    next.promise = (async () => httpRequestOnce(event))()
    await next.promise
  }
  await ctx.session.hook("http.request", async (event) => {
    try {
      await httpRequest(event)
    } catch {
      // No throw path may leave event.response unset (H73-1): an
      // unset response lets the host dispatch a real network
      // request to the .invalid dummy base. A response already
      // substituted stands; anything else becomes the coded 502
      // dispatch-unknown failure, with the raw throw never echoed
      // and no false not-dispatched claim.
      let current
      try { current = event.response } catch { current = undefined }
      if (!(current instanceof Response))
        event.response = bridgeDispatchUnknown(
          "failed while handling the request")
    }
  }, { providerID: authID })

  // Conversation correlation, ported from V1 chat.headers. The host
  // already sends x-opencode-session; the explicit x-maxrouter-*
  // headers (legacy x-multiverse-* is read-accepted by the bridge,
  // never emitted) add the hashed agent scope so two agents on one site never share a
  // tab/history. Identity degradation fails closed (F11): a
  // present-but-invalid session or agent identity is forwarded as a
  // sentinel the bridge refuses (BROWSER_INVALID_CONVERSATION), never
  // silently dropped into the shared unscoped namespace where agents
  // would merge. Absent identity stays absent.
  await ctx.session.hook("model.request", (event) => {
    if (!event.headers || typeof event.headers !== "object") return
    // Ownership first (H60-3): when the host fires every provider's
    // hook for one event, a sibling hook that strips before checking
    // ownership destroys the scope identity the owning provider set
    // (or its invalid-identity sentinel), merging agents into the
    // unscoped namespace. A sibling-named event is left exactly as
    // its owner left it; the owner's own hook strips and re-sets.
    if (siblingEvent(event)) return
    if (foreignEvent(event)) {
      // Our scope-header namespace never rides to a foreign provider,
      // stale or spoofed. A conflicting event naming this provider
      // beside another is unprovable ownership: strip and stamp the
      // invalid sentinel the bridge refuses, never leave it unscoped.
      stripScopeHeaders(event.headers)
      if (namedProviders(event).includes(authID))
        setScopeHeader(event.headers, CONVERSATION_HEADER, "invalid-conversation-identity!")
      return
    }
    // A setup-failed/disposed provider adds no scope identity: its
    // http.request hook refuses the turn exactly. An unnamed event
    // may be a live sibling's, so a dead hook strips only an event
    // that names this provider itself, never a sibling's identity.
    if (!isLive()) {
      if (namedProviders(event).includes(authID))
        stripScopeHeaders(event.headers)
      return
    }
    stripScopeHeaders(event.headers)
    const agent = event.agent
    const agentInvalid = agent !== undefined && agent !== null && agent !== ""
      && (typeof agent !== "string" || !agent.trim() || agent.length > 256)
    // "" is Magpie's no-session shape (`sessionID: session ?? ""`
    // in its plugin host), identical to absent; any other
    // present-but-invalid session still fails closed.
    if (event.sessionID !== undefined && event.sessionID !== null
        && event.sessionID !== ""
        && !validConversationKey(event.sessionID)) {
      setScopeHeader(event.headers, CONVERSATION_HEADER, "invalid-conversation-identity!")
      if (agentInvalid) setScopeHeader(event.headers, AGENT_HEADER, "invalid-agent-identity")
      return
    }
    // Absent/empty session: no conversation header, but the agent
    // scope still rides the request (never merge agents unscoped).
    if (validConversationKey(event.sessionID))
      setScopeHeader(event.headers, CONVERSATION_HEADER, event.sessionID)
    if (agentInvalid) setScopeHeader(event.headers, AGENT_HEADER, "invalid-agent-identity")
    else if (typeof agent === "string" && agent.trim())
      setScopeHeader(event.headers, AGENT_HEADER, digest(agent.trim()))
  }, { providerID: authID })

  // Never resend a website turn: veto every host retry for this provider.
  // The precise bridge error code surfaces to the user instead, and the
  // same session can continue with a new prompt after a stall/challenge.
  // A conflicting event (H77-1) is vetoed first, live or not: its
  // coded 502 carries dispatch_attempted:null because another hook
  // may already have dispatched the turn, so a host retry here is a
  // duplicate send. An event naming only this provider is vetoed
  // even when setup-failed/disposed (retrying only re-hits the exact
  // closed refusal); an unnamed event from a dead provider stays
  // inert so a live sibling can still veto its own, and a purely
  // foreign event is never ours to veto.
  await ctx.session.hook("retry", (event) => {
    try {
      const named = namedProviders(event)
      if (named.length && !named.includes(authID)) return
      if (!named.length && !isLive()) return
      event.decision = { retry: false }
    } catch {
      // Ownership unprovable (a throwing identity field): this hook
      // is providerID-filtered, so reaching it already implicates
      // this provider — veto rather than let the host retry a turn
      // that may already have been sent. A decision setter that
      // itself throws leaves nothing further this hook can do.
      try { event.decision = { retry: false } } catch {}
    }
  }, { providerID: authID })

  // Title generation is local bookkeeping, never a website turn.
  // Derive it from the user's own first line so sessions stay distinct.
  // A conflicting event (H77-1) is answered locally first, live or
  // not: returning unset let the host fall through to a real network
  // title request against the .invalid dummy base. The local result
  // claims nothing about dispatch. An event naming only this
  // provider is answered even when setup-failed/disposed; an unnamed
  // event from a dead provider stays inert for a live sibling, and a
  // purely foreign event is never ours to title.
  await ctx.session.hook("title", (event) => {
    try {
      const named = namedProviders(event)
      if (named.length && !named.includes(authID)) return
      if (!named.length && !isLive()) return
      const texts = (Array.isArray(event.messages) ? event.messages : [])
        .filter((m) => m?.role === "user")
        .map((m) => typeof m.content === "string" ? m.content
          : Array.isArray(m.content) ? m.content.map((part) => part?.text ?? "").join(" ") : "")
      const line = texts.join(" ").split("\n").map((l) => l.trim()).find(Boolean)
      event.result = line ? line.slice(0, 60) : providerName
    } catch {
      // A throwing identity/messages field must not leave the result
      // unset for a network title fall-through; the provider name is
      // a local title that claims nothing about dispatch.
      try { event.result = providerName } catch {}
    }
  }, { providerID: authID })

  // Legacy fallback for hosts that dispatch this provider as an AI SDK
  // package. Does not fire for the native package on 2.6.4.
  if (typeof ctx.aisdk?.hook === "function") {
    await ctx.aisdk.hook(
      "sdk",
      async (evt) => {
        const opts = evt?.options
        if (!opts || typeof opts !== "object") return
        // Conflicting ownership first (H77-1), live or not: an event
        // naming this provider beside another must never keep the
        // SDK's own network fetch (a real request to the .invalid
        // dummy base, with SDK retries enabled). Claim the options
        // as ":conflict" over any earlier claim and substitute a
        // fetch that answers the same coded 502 as http.request —
        // dispatch_attempted:null, automatic_retry:false, never a
        // not-dispatched claim and never an echo of the conflicting
        // IDs. Every hook the conflict names installs the same
        // refusal, so hook order cannot resurrect a loader dispatch;
        // a later event naming exactly one provider re-wraps over
        // the conflict claim below, while an unnamed reuse keeps
        // the refusal (ownership unprovable).
        // Snapshot the pre-wrap SDK options exactly once, before
        // the first claim overwrites them (H81-15): a later event
        // naming a foreign provider restores these instead of
        // leaving the foreign turn wrapped in our loader. An
        // already-claimed object keeps its first snapshot; a
        // claim with no snapshot (not made by this code) is never
        // "restored" to its own wrapped fetch.
        const snapshotOriginals = () => {
          if (typeof opts.__opencode2 !== "string"
              && !aisdkOriginals.has(opts))
            aisdkOriginals.set(opts, { fetch: opts.fetch,
              apiKey: opts.apiKey, maxRetries: opts.maxRetries })
        }
        if (conflictEvent(evt)) {
          snapshotOriginals()
          opts.__opencode2 = `${authID}:conflict`
          opts.apiKey = PLACEHOLDER
          opts.maxRetries = 0
          opts.fetch = async (input, init) => {
            const signal = init?.signal
              ?? (input instanceof Request ? input.signal : undefined)
            signal?.throwIfAborted()
            return providerConflictResponse()
          }
          return
        }
        // Ownership first (H60-3): a shared options object fired
        // through every provider's hook must end up wrapped by the
        // provider the event names, never by whichever sibling hook
        // ran first — the first provider's loader would dispatch
        // another site's turn to the wrong website. The claim marker
        // names its provider (":closed" for a setup-failed/disposed
        // claim, whose guarded fetch refuses exactly); the named
        // owner re-wraps over a sibling claim, an unnamed event
        // keeps the first live claim (ownership unprovable), and a
        // live provider re-wraps over a sibling's closed claim so a
        // dead hook never blocks a healthy dispatch.
        if (foreignEvent(evt)) {
          // A sibling-named event is that sibling's to re-wrap;
          // unwrapping here could strip the owner's wrap when
          // this hook runs after it. A truly foreign provider
          // (H81-15) must never inherit our claim: options first
          // claimed unnamed (or by a conflict) and then reused
          // naming a foreign provider stayed wrapped, so the
          // foreign turn dispatched through a MaxRouter loader
          // to the wrong website with the placeholder key and
          // retries disabled. Restore the exact pre-wrap SDK
          // options and drop the claim; with no snapshot to
          // restore, fail closed with the conflict refusal
          // rather than dispatch through our loader.
          if (siblingEvent(evt)) return
          if (typeof opts.__opencode2 !== "string") return
          const original = aisdkOriginals.get(opts)
          if (original) {
            for (const key of ["fetch", "apiKey", "maxRetries"]) {
              if (original[key] === undefined) delete opts[key]
              else opts[key] = original[key]
            }
            delete opts.__opencode2
            aisdkOriginals.delete(opts)
            aisdkClaimOwners.delete(opts)
          } else {
            opts.__opencode2 = `${authID}:conflict`
            opts.apiKey = PLACEHOLDER
            opts.maxRetries = 0
            opts.fetch = async (input, init) => {
              const signal = init?.signal
                ?? (input instanceof Request ? input.signal : undefined)
              signal?.throwIfAborted()
              return providerConflictResponse()
            }
          }
          return
        }
        const namedOwn = namedProviders(evt).includes(authID)
        const claim = typeof opts.__opencode2 === "string"
          ? opts.__opencode2 : null
        const claimClosed = claim?.endsWith(":closed") === true
        const claimOwner = claimClosed ? claim.slice(0, -":closed".length) : claim
        // H86-1: a claim by a previous, now-dead instance of this
        // same provider (dispose + re-setup reusing the options
        // object unnamed) is a closed claim in substance: the
        // live instance re-wraps instead of leaving the dead
        // instance's provider-disposed fetch in place. A claim by
        // THIS instance, or by a still-live instance, stands; an
        // unrecorded claim (not made by this code) keeps the old
        // first-claim rule unless the event names this provider.
        const recorded = aisdkClaimOwners.get(opts)
        const staleOwnClaim = claimOwner === authID && recorded
          && recorded.isLive !== isLive && !recorded.isLive()
        if (claimOwner === authID && !staleOwnClaim
            && !(namedOwn && recorded
              && recorded.isLive !== isLive && isLive()))
          return
        if (claim && !namedOwn
            && !((claimClosed || staleOwnClaim) && isLive())) return
        snapshotOriginals()
        opts.__opencode2 = isLive() ? authID : `${authID}:closed`
        aisdkClaimOwners.set(opts, { isLive })
        opts.apiKey = PLACEHOLDER
        opts.maxRetries = 0
        opts.fetch = wrapFetch(opts.fetch, opts.baseURL ?? baseURL, guardedLoaderOptions)
      },
      { providerID: authID }
    )
  }

  // The account's own model list, read once the sign-in settles and on
  // account change. Updates the captured inventory + reload only.
  // models() throws coded discovery errors instead of returning a
  // silent {}: a failure keeps the previous inventory, surfaces the
  // precise code + lastDiscoveryError, and is never retried here.
  const CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/
  const discoveryCodeOf = (error) => {
    for (const candidate of [error?.code, String(error?.message || "").split(":", 1)[0].trim()])
      if (typeof candidate === "string" && CODE_PATTERN.test(candidate)) return candidate
    return "BROWSER_OPERATION_FAILED"
  }
  // The provider-recorded lastDiscoveryError (auth action
  // "discovery-status") wins when it names this failure; anything
  // malformed, stale or for another site falls back to the sanitized
  // shape built from the coded error. Codes/timestamps only.
  const recordedDiscoveryError = async (error) => {
    const code = discoveryCodeOf(error)
    const innerStage = typeof error?.innerStage === "string"
      && /^[a-z][a-z0-9-]{0,63}$/.test(error.innerStage)
      ? error.innerStage : null
    const fallback = { code, site: authID, operation: "models",
      ...(innerStage ? { innerStage } : {}),
      at: Date.now(), automaticRetry: false }
    if (typeof auth?.action !== "function") return fallback
    try {
      const status = await Promise.race([
        auth.action("discovery-status", getAuth),
        new Promise((r) => setTimeout(() => r(null), 1_000))
      ])
      const raw = status?.lastDiscoveryError
      if (raw && typeof raw === "object" && raw.code === code && raw.site === authID
          && raw.operation === "models" && Number.isFinite(raw.at) && raw.at >= 0
          && raw.automaticRetry === false)
        return { code, site: authID, operation: "models",
          ...(typeof raw.innerStage === "string"
            && /^[a-z][a-z0-9-]{0,63}$/.test(raw.innerStage)
            ? { innerStage: raw.innerStage } : innerStage ? { innerStage } : {}),
          at: raw.at, automaticRetry: false }
    } catch {}
    return fallback
  }
  const reloadInventory = async () => {
    if (!isLive()) return
    try {
      await ctx.provider.reload()
      if (isLive()) await ctx.model?.reload?.()
    } catch (error) {
      console.error(`${pkg.name}: provider reload failed for ${authID}: ${discoveryCodeOf(error)}`)
    }
  }
  let expiryTimer = null
  const scheduleExpiryReload = () => {
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
    if (!isLive()) return
    const now = Date.now()
    const rows = inventory.raw instanceof Map
      ? [...inventory.raw.values()]
      : Array.isArray(inventory.raw) ? inventory.raw
      : Object.values(record(inventory.raw))
    let earliest = null
    for (const row of rows) {
      for (const expiresAt of [row?.tested?.expiresAt,
          row?.modelTestFlags?.expiresAt, row?.toolOptIn?.expiresAt]) {
        if (Number.isFinite(expiresAt) && expiresAt > now
            && (earliest === null || expiresAt < earliest))
          earliest = expiresAt
      }
    }
    if (earliest === null) {
      // V6: evidence that expired while a refresh was in flight (or
      // whose refresh failed, keeping the previous inventory) left
      // tool_call:true forever because no future expiry remained to
      // schedule. Re-project now so the claim drops immediately.
      const expired = rows.some((row) =>
        [row?.tested?.expiresAt, row?.modelTestFlags?.expiresAt,
          row?.toolOptIn?.expiresAt]
          .some((at) => Number.isFinite(at) && at <= now))
      if (expired && inventory.models.some((m) => m.tool_call === true)) {
        reprojectInventory(now)
        void reloadInventory()
      }
      return
    }
    // Cap at the platform timer bound; a capped wake simply
    // re-projects (still valid) and reschedules the remainder.
    const delay = Math.min(earliest - now + 5, 2_147_483_647)
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      if (!isLive()) return
      reprojectInventory()
      void reloadInventory().then(scheduleExpiryReload)
    }, delay)
    expiryTimer.unref?.()
  }
  let refreshGeneration = 0
  let refreshInFlight = null
  let refreshPending = false
  const refreshOnce = async () => {
    const generation = ++refreshGeneration
    // A queued trailing refresh supersedes this run's outcome: its
    // account/state is newer, so a stale result or diagnostic is
    // never applied over it.
    const current = () => isLive() && generation === refreshGeneration && !refreshPending
    if (typeof hooks.provider?.models !== "function") return
    const connection = await ctx.integration.connection.active(authID).catch?.(() => undefined)
    const a = await getAuth()
    if (!isLive() || refreshPending) return
    // H37-8: connection was read before getAuth(); an account switch
    // between the two labelled the new account's catalogue with the
    // old sourceConnection (another account could then see it).
    // Re-read and refuse to apply a mismatched pair; the credential
    // event queues a fresh refresh for the new account.
    const connectionNow = await ctx.integration.connection.active(authID).catch?.(() => undefined)
    const connectionKey = (c) => JSON.stringify(
      [c?.type ?? null, c?.id ?? null, c?.label ?? null, c?.method ?? null])
    if (connectionKey(connection) !== connectionKey(connectionNow)) {
      void refresh()
      return
    }
    if (!a) {
      // Never connected at startup is a normal state for the eight
      // providers, not a discovery failure. Losing a connected
      // account empties its inventory (another account must never
      // see it) — with a precise diagnostic, never silently.
      if (generation === 1) return
      if (!inventory.models.length && !inventory.sourceConnection && !inventory.lastDiscoveryError) return
      inventory.raw = {}
      inventory.models = []
      inventory.sourceConnection = undefined
      inventory.lastDiscoveryError = await recordedDiscoveryError(new Error("BROWSER_LOGIN_REQUIRED"))
      if (!current()) return
      console.error(`${pkg.name}: model discovery failed for ${authID}: BROWSER_LOGIN_REQUIRED; lastDiscoveryError=${JSON.stringify(inventory.lastDiscoveryError)}; model inventory emptied because no account is connected; no automatic retry was sent`)
      await reloadInventory()
      scheduleExpiryReload()
      return
    }
    let projected, got
    try {
      got = await hooks.provider.models({ id: authID, models: provider.models ?? {} }, { auth: a })
      if (!got || typeof got !== "object" || Array.isArray(got))
        throw new Error("BROWSER_CATALOGUE_UNAVAILABLE")
      projected = modelsFrom(got, authID, Date.now(), accountId)
      // An empty result (or every row dropped in projection) is a
      // discovery failure, not "the site offers no models": upstream
      // discovery throws BROWSER_CATALOGUE_EMPTY for a settled-empty
      // picker, so a {} here is a contract break to surface.
      if (!projected.length)
        throw new Error(Object.keys(got).length ? "BROWSER_CATALOGUE_UNAVAILABLE" : "BROWSER_CATALOGUE_EMPTY")
    } catch (error) {
      if (!current()) return
      inventory.lastDiscoveryError = await recordedDiscoveryError(error)
      if (!current()) return
      // A missing chat map / unsupported-by-design site is not a
      // transient discovery failure: no selectable models may remain
      // advertised on this host, so the stale inventory empties
      // (with the coded diagnostic) instead of being kept like other
      // failures and then failing at chat time.
      if (["BROWSER_MAPPING_REQUIRED",
        "EXISTING_BROWSER_SITE_UNSUPPORTED"]
        .includes(inventory.lastDiscoveryError.code)) {
        inventory.raw = {}
        inventory.models = []
        inventory.sourceConnection = undefined
        console.error(`${pkg.name}: model discovery failed for ${authID}: ${inventory.lastDiscoveryError.code}; lastDiscoveryError=${JSON.stringify(inventory.lastDiscoveryError)}; model inventory emptied because the site is unsupported by design / its chat map is missing; zero models advertised; no automatic retry was sent`)
      } else {
        console.error(`${pkg.name}: model discovery failed for ${authID}: ${inventory.lastDiscoveryError.code}; lastDiscoveryError=${JSON.stringify(inventory.lastDiscoveryError)}; previous model inventory kept (${inventory.models.length} model(s)); no automatic retry was sent`)
      }
      await reloadInventory()
      scheduleExpiryReload()
      return
    }
    // H37-8 (apply-time): the account may also switch while
    // discovery runs; never label/apply rows fetched for the old
    // auth under the new connection, or vice versa.
    const authNow = await getAuth().catch(() => undefined)
    const authKey = (x) => JSON.stringify([x?.type ?? null,
      x?.access ?? x?.key ?? "", x?.refresh ?? "",
      x?.profileId ?? x?.profile ?? null, x?.accountId ?? null])
    if (!authNow || authKey(authNow) !== authKey(a)) {
      void refresh()
      return
    }
    if (!current()) return
    inventory.raw = got
    inventory.models = projected
    inventory.sourceConnection = connection
    inventory.lastDiscoveryError = null
    await reloadInventory()
    scheduleExpiryReload()
  }
  // Coalesce: a credential-event burst shares the in-flight discovery
  // and queues at most one trailing run — never a parallel storm of
  // browser discoveries, and never an automatic retry of a failure.
  const refresh = () => {
    if (refreshInFlight) {
      refreshPending = true
      return refreshInFlight
    }
    refreshInFlight = (async () => {
      do {
        refreshPending = false
        await refreshOnce()
      } while (refreshPending && isLive())
    })().catch((error) => {
      console.error(`${pkg.name}: model refresh failed for ${authID}: ${discoveryCodeOf(error)}; no automatic retry was sent`)
    }).finally(() => { refreshInFlight = null })
    return refreshInFlight
  }
  // Await the first refresh (bounded) so a fresh host process lists the
  // connected account's models instead of racing process exit; discovery
  // continues in the background past the bound and reloads when done.
  const firstRefresh = Promise.race(
    [refresh(), new Promise((r) => setTimeout(r, 60_000))])

  if (ctx.event?.subscribe) {
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["credential.switched", "credential.updated"]
        })) {
          if (!isLive()) return
          if ((event?.type === "credential.switched" || event?.type === "credential.updated") &&
              event?.data?.integrationID === authID) {
            loaded = null
            void refresh()
          }
        }
      } catch {}
    })()
  }

  return {
    hooks,
    firstRefresh,
    // Mark this provider disposed BEFORE tearing its hooks down, so
    // every retained host callback refuses exactly from this instant
    // even if the provider's own dispose throws or hangs.
    dispose: async () => {
      if (state.active) {
        state.active = false
        state.closedStage = "provider-disposed"
      }
      if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
      loaded = null
      await hooks?.dispose?.()
    }
  }
}

// Required host domains. Missing any of these previously produced a
// silently empty plugin (optional chaining everywhere); setup now fails
// loudly so the host log names the actual contract break.
const REQUIRED = [
  ["integration.transform", (ctx) => ctx.integration?.transform],
  ["integration.connection.active", (ctx) => ctx.integration?.connection?.active],
  ["provider.transform", (ctx) => ctx.provider?.transform],
  ["provider.reload", (ctx) => ctx.provider?.reload],
  ["session.hook", (ctx) => ctx.session?.hook]
]

export async function setup(ctx, mod = v1, options = {}) {
  const missing = REQUIRED.filter(([, get]) => typeof get(ctx ?? {}) !== "function").map(([name]) => name)
  if (missing.length)
    throw new Error(`${pkg.name}: missing required host domain(s): ${missing.join(", ")}; plugin not registered`)
  // Per-account entries (docs/ACCOUNTS.md): the production entry
  // (default export below) reads the existing account registry
  // read-only and registers one extra provider per enabled slot>=2
  // account beside the legacy entries, bound to that account's
  // isolated profile and ui3 identities. Slot 1 keeps its shipped
  // site-id route/ui2 identities so existing selections keep
  // working, but only while slot 1 is enabled: once a registry
  // exists, a disabled/removed/absent slot 1 registers no legacy
  // entry (the registry snapshot is forwarded to the legacy entries
  // so they gate on the same state; no registry file forwards null,
  // the legacy-only install, unchanged). A corrupt/unreadable
  // registry registers no per-account entry (never a guessed
  // account) and logs its precise code; the legacy entries still
  // register. Direct setup() callers (tests, host doubles) opt in
  // explicitly via options.accountRegistry or
  // options.accountEntries === "auto", so a double never reads the
  // owner's real registry by accident. Registry changes are picked
  // up on host restart.
  let accountPlugins = []
  let legacyRegistry
  if (options.accountRegistry !== undefined
    || options.accountEntries === "auto") {
    legacyRegistry = options.accountRegistry
    try {
      const registry = options.accountRegistry !== undefined
        ? options.accountRegistry
        : await new AccountRegistryStore().loadIfExists()
      legacyRegistry = registry
      if (registry !== null)
        accountPlugins = accountSitePlugins(registry)
          .filter((fn) => fn.slot > 1)
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(String(error?.message || ""))?.[0]
        ?? "ACCOUNT_REGISTRY_UNAVAILABLE"
      console.error(`${pkg.name}: per-account providers not registered (${code}); legacy providers remain; fix the account registry and restart the host`)
    }
  }
  const live = { on: true }
  const hooks = []
  const disposers = []
  const firstRefreshes = []
  const failures = []
  let skipped = 0
  for (const fn of [...pluginsOf(mod), ...accountPlugins]) {
    let created
    try {
      // Per-site option maps are narrowed by the provider's site id
      // (attached in index.mjs) before its runtime is created, so an
      // unknown option fails that provider closed instead of leaking
      // into every site. The registry snapshot rides only to legacy
      // (unbound) entries, which strip it before option validation;
      // bound account entries already carry their account.
      const siteOptions = optionsFor(fn.siteId, ctx.options ?? {})
      const fnOptions = legacyRegistry !== undefined && !fn.accountId
        ? { ...siteOptions, accountRegistry: legacyRegistry }
        : siteOptions
      const hook = await setupPlugin(ctx, async (input, options) => {
        created = await fn(input, options)
        return created
      }, live, fnOptions, fn.accountId ?? null)
      if (hook === null) skipped++
      else {
        hooks.push(hook.hooks)
        disposers.push(hook.dispose)
        firstRefreshes.push(hook.firstRefresh)
      }
    } catch (e) {
      // A host registration failure must not leak the runtime/helper that was
      // already created. Cleanup failure must not stop the other providers.
      failures.push(e)
      await Promise.resolve().then(() => created?.dispose?.()).catch(() => {})
      // Surface the precise coded cause (code only, never the raw
      // message, which can carry paths or secrets) so an invalid
      // plugin-options shape is diagnosable from the host log.
      const failureCode = /^[A-Z][A-Z0-9_]{2,63}/.exec(
        String(e?.code || e?.message || ""))?.[0]
      console.error(`${pkg.name}: browser provider setup failed for ${fn.siteId ?? "unknown site"}${failureCode ? ` (${failureCode})` : ""}; check local configuration`)
    }
  }
  // Registration stayed serial (host transforms), but the bounded
  // first-discovery waits run concurrently: worst case is one 60s
  // bound for all providers, not 60s per provider in sequence.
  await Promise.allSettled(firstRefreshes)
  if (!hooks.length && failures.length) {
    live.on = false
    throw new Error(`${pkg.name}: no browser provider registered (${failures.length} setup failure(s)); see host log`)
  }
  // Every entry account-gated off (all slot 1 disabled/absent) is a
  // clean registration of nothing, not a setup failure.
  if (!hooks.length && skipped)
    console.error(`${pkg.name}: no browser provider registered: every account slot 1 is disabled or absent in the account registry; enable or add slot 1 and restart the host`)
  return async () => {
    live.on = false
    // Each disposer marks its provider disposed before tearing its
    // hooks down, so retained host callbacks refuse exactly and
    // never dispatch after dispose.
    await Promise.allSettled(disposers.map((dispose) => dispose()))
  }
}

// Dual-entrypoint shape: V2 reads id/setup. The default must NOT carry
// a `server` function: Magpie/OpenCode V1 loaders treat
// `export default { id, server }` as the single V1 plugin and ignore
// every named export, so a stub server() returning {} hid all eight
// providers ("no plugin signs in to arena", live-reproduced in Magpie
// 0.1.6914). Without `server`, V1 loaders call every named provider
// function in opencode.mjs, which is the V1 surface.
export default {
  id: pkg.name,
  setup: (ctx) => setup(ctx, v1, { accountEntries: "auto" })
}
// A 1.x sign-in result as a 2.x credential: OAuth for both kinds, the 1.x
// auth kept whole in its metadata. No refresh is registered, so 2.x hands
// the credential over as it is and the plugin's own loader renews it.
// Heal epoch-expired browser-profile credentials from older sign-ins:
// hosts revalidating between rounds/turns dropped them as "API key is
// invalid" (owner v0.1.9 round-2/agent AUTH). The profile reference
// does not expire; normalize to far future.
function credentialExpires(value) {
  const n = int(value)
  return n > Date.now() ? n : Date.now() + 10 * 365 * 24 * 3600 * 1000
}
export function credentialOf(methodID, r) {
  if (!r || r.type !== "success") {
    // Only a coded failure name may surface; a raw sign-in message
    // can carry URLs or tokens and is never echoed to the host.
    const raw = String(r?.error || r?.message || "")
    const code = /^[A-Z][A-Z0-9_]{2,63}/.exec(raw)?.[0]
    throw new Error(code ? `the sign-in failed (${code})` : "the sign-in failed")
  }
  const { type: _t, provider: _p, ...rest } = r
  const saved = json("key" in r ? { type: "api", ...rest } : { type: "oauth", ...rest })
  if (!saved || typeof saved !== "object") throw new Error("the sign-in failed")
  // A "success" carrying no credential is not a sign-in: an empty
  // access/key must fail here, never become a stored credential
  // with a far-future expiry that every later request trusts and
  // then fails on opaquely. The value itself is never echoed.
  const credential = saved.type === "api" ? saved.key : saved.access
  if (typeof credential !== "string" || !credential.trim())
    throw new Error("the sign-in failed (empty credential; "
      + "sign in again in the browser window, then retry Connect)")
  saved.expires = credentialExpires(saved.expires)
  if (saved.type === "api")
    return {
      type: "oauth",
      methodID,
      access: saved.key,
      refresh: "",
      expires: credentialExpires(saved.expires),
      metadata: { v1: saved }
    }
  return {
    type: "oauth",
    methodID,
    access: saved.access,
    refresh: typeof saved.refresh === "string" ? saved.refresh : "",
    expires: credentialExpires(saved.expires),
    metadata: { v1: saved }
  }
}
