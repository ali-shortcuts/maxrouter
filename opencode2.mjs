// opencode2.mjs
//
// The OpenCode 2.x face of this package.
//
// OpenCode 2.x loads `exports["."]` and wants its default export to be
// { id, setup(ctx) }. Our plugins are written for OpenCode 1.x / magpie's
// plugin host (named function exports), which 2.x does not look for — so
// before this file existed, `main` pointed at index.mjs and 2.x loaded the
// package and registered nothing at all.
//
// What 1.x hooks carry over to 2.x:
//
//   auth.methods     → the integration's sign-in methods
//   config()         → the provider, its package, base URL and models
//   provider.models  → the signed-in account's own model list
//   auth.loader      → each request's base URL, key, headers and fetch
//
// Magpie-specific usage/checkin/actions and its hook map are not ported to
// the 2.x API. The site provider's sequential host-tool marker bridge is
// separate: it is carried by the intercepted OpenAI-compatible request and
// returned as the standard host tool-call response, without running tools
// inside this plugin.

import { readFileSync } from "node:fs"
import * as v1 from "./opencode.mjs"

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))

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
const nonEmpty = (o) => (Object.keys(o).length ? o : undefined)

// Convert the live website model catalogue to OpenCode's provider model
// contract. tool_call is set only for this package's guarded host bridge;
// OpenCode itself remains the executor of every local tool.
export function modelsFrom(list, providerID) {
  return Object.entries(record(list)).map(([key, m]) => {
    const entry = record(m)
    return {
      id: String(entry.id ?? key),
      modelID: String(entry.id ?? key),
      providerID,
      name: String(entry.name ?? key),
      capabilities: {
        tools: entry.tool_call === true,
        input: ["text"],
        output: ["text"]
      },
      variants: [],
      time: { released: 0 },
      cost: [],
      status: "active",
      enabled: true,
      // Website limits are unknown and never invented: 0 is the 2.x
      // "unknown" sentinel here, not a verified context/output limit.
      limit: {
        context: int(entry.limit?.context),
        output: int(entry.limit?.output)
      }
    }
  })
}

// The plugins this package exports, read the way magpie's host and OpenCode
// 1.x read them: a default {server} is the plugin, else every function
// export and every {server} object. Non-function helper exports (SITES,
// buildInfo, banner) are objects/values and are skipped here.
export function pluginsOf(mod) {
  const d = mod?.default
  if (d && typeof d === "object" && ("server" in d || "id" in d || "tui" in d))
    return typeof d.server === "function" ? [d.server] : []
  const out = []
  for (const value of Object.values(mod ?? {})) {
    const fn =
      typeof value === "function"
        ? value
        : value && typeof value === "object" && typeof value.server === "function"
          ? value.server
          : null
    if (fn && !out.includes(fn)) out.push(fn)
  }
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
    const o = await options()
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

async function setupPlugin(ctx, fn, live, options) {
  const directory = ctx?.location?.directory ?? process.cwd()

  const hooks =
    (await fn(
      { client: undefined, directory, worktree: directory, project: {}, serverUrl: undefined, $: undefined },
      options
    )) ?? {}

  // The plugin registers its provider through config(); 2.x hands that
  // config back so the provider can be transformed.
  const cfg = { provider: {} }
  // A broken provider config must surface, not register as "no models".
  await hooks.config?.(cfg)

  const auth = hooks.auth
  const authID = auth?.provider ? String(auth.provider) : undefined
  const providers = record(cfg.provider)
  const provider = record(providers[authID ?? ""])
  // V2 names AI-SDK-backed provider packages with the "aisdk:" scheme.
  // V1's "npm" field is a bare package name, so passing it through unchanged
  // registers a source that the V2 loader cannot classify as an AI SDK package.
  const legacyPackage = String(provider.npm ?? provider.package ?? "@ai-sdk/openai-compatible")
  const npm = legacyPackage.startsWith("aisdk:") || legacyPackage.startsWith("@opencode/ai/")
    ? legacyPackage
    : `aisdk:${legacyPackage}`
  const baseURL = provider.api ?? provider.options?.baseURL ?? hooks.provider?.baseURL

  // ---- sign-in methods --------------------------------------------------

  if (authID && Array.isArray(auth.methods) && auth.methods.length) {

    await ctx.integration?.transform?.((editor) => {
      let keyed = false
      auth.methods.forEach((m, i) => {
        if (!m) return
        const label = String(m.label ?? authID)
        // A paste-style method needs no authorize(): 2.x registers it as a
        // plain key the user pastes in.
        if (m.type === "api" && typeof m.authorize !== "function") {
          if (keyed) return
          keyed = true
          editor.method?.update?.({
            integrationID: authID,
            method: { type: "key", label, ...(m.placeholder ? { placeholder: String(m.placeholder) } : {}) }
          })
          return
        }
        if (typeof m.authorize !== "function") return
        editor.method?.update?.({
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
  }

  // ---- the provider -----------------------------------------------------


  let listed = []
  if (authID) {
    const info = {
      id: authID,
      integrationID: authID,
      name: String(provider.name ?? authID),
      activation: "auto",
      package: npm,
      ...(baseURL ? { settings: { baseURL: String(baseURL) } } : {})
    }
    listed = modelsFrom(provider.models ?? hooks.provider?.models ?? {}, authID)
    await ctx.provider?.transform?.((editor) => {
      editor.add?.({ info, models: listed })
    })
  }

  // ---- requests ---------------------------------------------------------

  // The loader's options for the account signed in now, read again when the
  // account changes.
  let loaded = null
  const getAuth = async () => {
    const c = await ctx.integration?.connection?.active(authID).catch?.(() => undefined)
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

  if (authID && typeof ctx.aisdk?.hook === "function") {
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

  // The account's own model list, read once the sign-in settles. 2.x has no
  // provider.models hook, so this runs here and reloads on account change.
  let refreshGeneration = 0
  const refresh = async () => {
    const generation = ++refreshGeneration
    const current = () => live.on && generation === refreshGeneration
    if (!authID || typeof hooks.provider?.models !== "function") return
    const a = await getAuth()
    if (!current() || (!a && generation === 1)) return
    const got = a
      ? await hooks.provider.models({ id: authID, models: provider.models ?? {} }, { auth: a })
      : provider.models ?? {}
    if (!got || typeof got !== "object" || !current()) return
    const models = modelsFrom(got, authID)
    await ctx.provider?.transform?.((editor) => {
      if (!current()) return
      editor.add?.({
        info: {
          id: authID,
          integrationID: authID,
          name: String(provider.name ?? authID),
          activation: "auto",
          package: npm,
          ...(baseURL ? { settings: { baseURL: String(baseURL) } } : {})
        },
        models
      })
    })
    if (!current()) return
    await ctx.provider?.reload?.()
    if (current()) await ctx.model?.reload?.()
  }
  void refresh().catch(() => {})

  if (authID && ctx.event?.subscribe) {
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["credential.switched", "credential.updated"]
        })) {
          if (!live.on) return
          if (event?.type === "credential.switched" && event?.data?.integrationID === authID) {
            loaded = null
            void refresh().catch(() => {})
          } else if (event?.type === "credential.updated" && event?.data?.integrationID === authID) {
            loaded = null
            void refresh().catch(() => {})
          }
        }
      } catch {}
    })()
  }

  return hooks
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
  if (!r || r.type !== "success")
    throw new Error(r?.error || r?.message || "the sign-in failed")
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

export async function setup(ctx, mod = v1) {
  const live = { on: true }
  const hooks = []
  for (const fn of pluginsOf(mod)) {
    let created
    try {
      hooks.push(await setupPlugin(ctx, async (...args) => {
        created = await fn(...args)
        return created
      }, live, {}))
    } catch (e) {
      // A host registration failure must not leak the runtime/helper that was
      // already created. Cleanup failure must not stop the other providers.
      await Promise.resolve().then(() => created?.dispose?.()).catch(() => {})
      console.error(`${pkg.name}: browser provider setup failed; check local configuration`)
    }
  }
  return async () => {
    live.on = false
    await Promise.allSettled(hooks.map((hook) => hook?.dispose?.()))
  }
}

export default { id: pkg.name, setup: (ctx) => setup(ctx) }
