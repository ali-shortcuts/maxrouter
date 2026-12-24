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
//   vetoes every retry for these providers.
// - Title generation is answered locally (title hook result) and other
//   auxiliary kinds fail closed, compaction included: compaction is
//   host-local bookkeeping, never a website turn. No auxiliary request
//   may pollute the site conversation, and no compaction summary is
//   invented or sent to the website on the user's behalf; a host that
//   needs one must produce it locally or start a new session.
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
    if (typeof o.fetch !== "function") return Response.json({ error: { code: "BROWSER_ONLY_POLICY", message: "The local browser bridge is unavailable; no network fallback was used." } }, { status: 400 })
    if (req) {
      // Forward Request streams to the bounded local reader, not req.text().
      // Reuse the original body stream directly: cloning a Request can tee
      // it in some runtimes and prevent cancellation reaching its producer.
      // Preserve the init overrides rather than silently dropping them.
      return o.fetch(new Request(url, {
        ...init, method: init.method ?? req.method, headers,
        body: init.body === undefined ? req.body : init.body,
        signal: init.signal ?? req.signal, duplex: "half"
      }))
    }
    return o.fetch(url, { ...init, headers })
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

async function setupPlugin(ctx, fn, live, options, accountId = null) {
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
            const inputs = Object.fromEntries(
              Object.entries(record(answer)).map(([k, v]) => [k, String(v)])
            )
            const r = await m.authorize(inputs)
            if (m.type === "api") {
              return {
                url: "",
                instructions: "",
                mode: "auto",
                callback: Promise.resolve().then(() => credentialOf(`v1-${i}`, r))
              }
            }
            if (r?.method === "code")
              return {
                url: String(r.url ?? ""),
                instructions: String(r.instructions ?? ""),
                mode: "code",
                callback: async (code) => credentialOf(`v1-${i}`, await r.callback(code))
              }
            const callback = Promise.resolve()
              .then(() => r.callback())
              .then((res) => credentialOf(`v1-${i}`, res))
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
    const fp = JSON.stringify([a.type, a.access ?? a.key ?? "", a.refresh ?? ""])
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
    const opts = await loaderOptions()
    if (typeof opts.fetch !== "function")
      return Response.json({ error: { code: "BROWSER_ONLY_POLICY", message: "The local browser bridge is unavailable; no network fallback was used." } }, { status: 400 })
    return opts.fetch(request)
  }

  // Hooks are registered with a providerID filter; if a host event
  // nevertheless names another provider, it is not ours to answer,
  // veto, title or scope — eight unfiltered hooks would otherwise
  // overwrite each other (and foreign providers' retries/titles).
  const foreignEvent = (event) => {
    const named = [event?.providerID, event?.model?.providerID]
      .filter((value) => typeof value === "string" && value)
    return named.some((value) => value !== authID)
  }

  // Primary dispatch path (native package): substitute the bridge reply.
  // Only the agent loop ("primary") may become a website turn. Every
  // auxiliary kind fails closed — compaction included: compaction is
  // host-local bookkeeping, so it is never sent to the website, never
  // pollutes the site conversation, and no summary is invented for it.
  await ctx.session.hook("http.request", async (event) => {
    if (foreignEvent(event)) return
    if (!live.on) {
      // Disposed: substitute a coded failure. Returning without a
      // response would let the host dispatch a real network request
      // to the .invalid dummy base with our scope headers attached.
      event.response = Response.json(
        { error: { code: "BROWSER_RUNTIME_CLOSED", message: "The MaxRouter plugin is disposed; no browser message was sent and no network fallback was used." } },
        { status: 502 })
      return
    }
    if (event.kind && event.kind !== "primary") {
      event.response = Response.json(
        { error: { code: "BROWSER_UNSUPPORTED_PARAMETER", message: event.kind === "compaction"
          ? "Compaction is host-local and is not sent to the website; no browser message was sent. Summarize locally or start a new session; the website conversation is unchanged."
          : `Auxiliary ${event.kind} requests are not sent to the website; no browser message was sent.` } },
        { status: 400 }
      )
      return
    }
    try {
      event.response = await localFetch(event.request)
    } catch {
      // A throw here must still substitute a response: returning
      // unset would let the host dispatch a real network request to
      // the .invalid dummy base with scope headers attached.
      event.response = Response.json(
        { error: { code: "BROWSER_OPERATION_FAILED", message: "The local browser bridge failed before dispatch; no browser message was sent and no network fallback was used." } },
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
        const text = await event.response.clone().text()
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
    // Our scope-header namespace never rides to a foreign provider,
    // stale or spoofed; strip first, then decide ownership.
    stripScopeHeaders(event.headers)
    if (foreignEvent(event)) return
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
  await ctx.session.hook("retry", (event) => {
    if (foreignEvent(event)) return
    event.decision = { retry: false }
  }, { providerID: authID })

  // Title generation is local bookkeeping, never a website turn.
  // Derive it from the user's own first line so sessions stay distinct.
  await ctx.session.hook("title", (event) => {
    if (foreignEvent(event)) return
    const texts = (Array.isArray(event.messages) ? event.messages : [])
      .filter((m) => m?.role === "user")
      .map((m) => typeof m.content === "string" ? m.content
        : Array.isArray(m.content) ? m.content.map((part) => part?.text ?? "").join(" ") : "")
    const line = texts.join(" ").split("\n").map((l) => l.trim()).find(Boolean)
    event.result = line ? line.slice(0, 60) : providerName
  }, { providerID: authID })

  // Legacy fallback for hosts that dispatch this provider as an AI SDK
  // package. Does not fire for the native package on 2.6.4.
  if (typeof ctx.aisdk?.hook === "function") {
    await ctx.aisdk.hook(
      "sdk",
      async (evt) => {
        const opts = evt?.options
        if (!opts || opts.__opencode2) return
        opts.__opencode2 = true
        opts.apiKey = PLACEHOLDER
        opts.maxRetries = 0
        opts.fetch = wrapFetch(opts.fetch, opts.baseURL ?? baseURL, loaderOptions)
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
    const fallback = { code, site: authID, operation: "models", at: Date.now(), automaticRetry: false }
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
        return { code, site: authID, operation: "models", at: raw.at, automaticRetry: false }
    } catch {}
    return fallback
  }
  const reloadInventory = async () => {
    if (!live.on) return
    try {
      await ctx.provider.reload()
      if (live.on) await ctx.model?.reload?.()
    } catch (error) {
      console.error(`${pkg.name}: provider reload failed for ${authID}: ${discoveryCodeOf(error)}`)
    }
  }
  let expiryTimer = null
  const scheduleExpiryReload = () => {
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null }
    if (!live.on) return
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
    if (earliest === null) return
    // Cap at the platform timer bound; a capped wake simply
    // re-projects (still valid) and reschedules the remainder.
    const delay = Math.min(earliest - now + 5, 2_147_483_647)
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      if (!live.on) return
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
    const current = () => live.on && generation === refreshGeneration && !refreshPending
    if (typeof hooks.provider?.models !== "function") return
    const connection = await ctx.integration.connection.active(authID).catch?.(() => undefined)
    const a = await getAuth()
    if (!live.on || refreshPending) return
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
      // A missing chat map is not a transient discovery failure:
      // no selectable models may remain advertised on this host, so
      // the stale inventory empties (with the coded diagnostic)
      // instead of being kept like other failures.
      if (inventory.lastDiscoveryError.code === "BROWSER_MAPPING_REQUIRED") {
        inventory.raw = {}
        inventory.models = []
        inventory.sourceConnection = undefined
        console.error(`${pkg.name}: model discovery failed for ${authID}: BROWSER_MAPPING_REQUIRED; lastDiscoveryError=${JSON.stringify(inventory.lastDiscoveryError)}; model inventory emptied because the chat map is missing; no automatic retry was sent`)
      } else {
        console.error(`${pkg.name}: model discovery failed for ${authID}: ${inventory.lastDiscoveryError.code}; lastDiscoveryError=${JSON.stringify(inventory.lastDiscoveryError)}; previous model inventory kept (${inventory.models.length} model(s)); no automatic retry was sent`)
      }
      await reloadInventory()
      scheduleExpiryReload()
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
      } while (refreshPending && live.on)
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
          if (!live.on) return
          if ((event?.type === "credential.switched" || event?.type === "credential.updated") &&
              event?.data?.integrationID === authID) {
            loaded = null
            void refresh()
          }
        }
      } catch {}
    })()
  }

  return { hooks, firstRefresh }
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
      else { hooks.push(hook.hooks); firstRefreshes.push(hook.firstRefresh) }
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
    await Promise.allSettled(hooks.map((hook) => hook?.dispose?.()))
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
  if (saved && typeof saved === "object") saved.expires = credentialExpires(saved.expires)
  if (!saved || typeof saved !== "object") throw new Error("the sign-in failed")
  if (saved.type === "api")
    return {
      type: "oauth",
      methodID,
      access: String(saved.key ?? ""),
      refresh: "",
      expires: credentialExpires(saved.expires),
      metadata: { v1: saved }
    }
  return {
    type: "oauth",
    methodID,
    access: String(saved.access ?? ""),
    refresh: String(saved.refresh ?? ""),
    expires: credentialExpires(saved.expires),
    metadata: { v1: saved }
  }
}
