// Bug-hunt cycle 78 fixer lane B (hosts): H77-1.
// A conflicting OpenCode 2.x event (this provider named beside
// another) got the coded 502 provider-identity-conflict response on
// http.request (H73-1), but escaped every other path: the retry hook
// treated it as purely foreign and never vetoed, so the host could
// resend a turn another hook may already have dispatched; the title
// hook returned unset, falling through to a network title request
// against the .invalid dummy base; and the aisdk wrap returned
// unwrapped, leaving the SDK network fetch and its retries enabled.
// Every path must now treat a conflict as partly ours, live or
// disposed, while a purely foreign event stays untouched and an
// unnamed event from a dead provider stays inert for a live sibling.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import { setup } from "../../opencode2.mjs"

function providerDouble(site, counters) {
  return Object.assign(async () => ({
    config: async (cfg) => {
      cfg.provider[site] = {
        name: site, api: "https://multiverse-browser.invalid/v1", models: {},
      }
    },
    auth: {
      provider: site,
      methods: [{ type: "oauth", label: site,
        authorize: async () => ({ type: "success", access: "x" }) }],
      loader: async () => ({
        baseURL: "https://multiverse-browser.invalid/v1", key: "k",
        fetch: async () => {
          counters.dispatch[site]++
          return Response.json({ site })
        },
      }),
    },
    provider: { models: async () => ({}) },
    dispose: async () => {},
  }), { siteId: site })
}

async function twoProviders() {
  const counters = { dispatch: { duckai: 0, gemma: 0 }, network: 0 }
  const hooks = []
  const sdk = []
  const ctx = {
    options: {},
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id }), method: { update() {} },
      }),
      connection: { active: async () => undefined },
    },
    provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
    model: { reload: async () => {} },
    session: {
      hook: async (name, cb, opts) => {
        hooks.push({ name, cb, opts })
        return { dispose: async () => {} }
      },
    },
    aisdk: { hook: async (name, cb, opts) => { sdk.push({ name, cb, opts }) } },
  }
  const cleanup = await setup(ctx, {
    Duck: providerDouble("duckai", counters),
    Gemma: providerDouble("gemma", counters),
  }, {})
  const hookOf = (name, id) =>
    hooks.find((h) => h.name === name && h.opts.providerID === id).cb
  const sdkOf = (id) => sdk.find((s) => s.opts.providerID === id).cb
  const networkOpts = () => ({
    baseURL: "https://multiverse-browser.invalid/v1",
    apiKey: "real-account-key",
    maxRetries: 5,
    fetch: async () => {
      counters.network++
      throw new Error("network")
    },
  })
  return { counters, hooks, sdk, cleanup, hookOf, sdkOf, networkOpts }
}

const SECRET = "foreign-secret-provider-id"
const conflicts = [
  { providerID: "duckai", model: { providerID: SECRET } },
  { providerID: SECRET, model: { providerID: "duckai" } },
  { providerID: "duckai", model: { providerID: "gemma" } },
  { providerID: "gemma", model: { providerID: "duckai" } },
]

describe("H77-1 conflict events get the retry veto", () => {
  test("every conflict shape is vetoed; purely foreign stays untouched", async () => {
    const { cleanup, hookOf } = await twoProviders()
    try {
      for (const named of conflicts) {
        const evt = { decision: { retry: true, delay: 1000 }, ...named }
        await hookOf("retry", "duckai")(evt)
        expect(evt.decision).toEqual({ retry: false })
      }
      // Both hooks the conflict names veto, in either order.
      for (const order of [["duckai", "gemma"], ["gemma", "duckai"]]) {
        const evt = { decision: { retry: true },
          providerID: "duckai", model: { providerID: "gemma" } }
        for (const id of order) await hookOf("retry", id)(evt)
        expect(evt.decision).toEqual({ retry: false })
      }
      const foreign = { decision: { retry: true },
        providerID: "some-other-provider",
        model: { providerID: "some-other-provider" } }
      await hookOf("retry", "duckai")(foreign)
      await hookOf("retry", "gemma")(foreign)
      expect(foreign.decision).toEqual({ retry: true })
    } finally { await cleanup() }
  })

  test("disposed: conflict and own-named still veto, unnamed stays inert", async () => {
    const { cleanup, hookOf } = await twoProviders()
    await cleanup()
    const conflict = { decision: { retry: true },
      providerID: "duckai", model: { providerID: "gemma" } }
    await hookOf("retry", "duckai")(conflict)
    expect(conflict.decision).toEqual({ retry: false })
    const own = { decision: { retry: true }, providerID: "duckai" }
    await hookOf("retry", "duckai")(own)
    expect(own.decision).toEqual({ retry: false })
    // Unnamed from a dead provider: a live sibling may own it.
    const unnamed = { decision: { retry: true } }
    await hookOf("retry", "duckai")(unnamed)
    expect(unnamed.decision).toEqual({ retry: true })
  })

  test("a throwing identity field still vetoes instead of falling through", async () => {
    const { cleanup, hookOf } = await twoProviders()
    try {
      const evt = { decision: { retry: true } }
      Object.defineProperty(evt, "providerID", {
        get() { throw new Error(SECRET) } })
      await hookOf("retry", "duckai")(evt)
      expect(evt.decision).toEqual({ retry: false })
    } finally { await cleanup() }
  })
})

describe("H77-1 conflict events are titled locally", () => {
  test("every conflict shape gets a local result; foreign stays untouched", async () => {
    const { cleanup, hookOf } = await twoProviders()
    try {
      for (const named of conflicts) {
        const evt = { messages: [{ role: "user", content: "Plan the trip" }],
          ...named }
        await hookOf("title", "duckai")(evt)
        expect(evt.result).toBe("Plan the trip")
      }
      const foreign = { providerID: "some-other-provider",
        messages: [{ role: "user", content: "hi" }] }
      await hookOf("title", "duckai")(foreign)
      await hookOf("title", "gemma")(foreign)
      expect(foreign.result).toBeUndefined()
    } finally { await cleanup() }
  })

  test("disposed: conflict and own-named still titled, unnamed stays inert", async () => {
    const { cleanup, hookOf } = await twoProviders()
    await cleanup()
    const conflict = { providerID: "duckai",
      model: { providerID: "gemma" },
      messages: [{ role: "user", content: "Still local" }] }
    await hookOf("title", "duckai")(conflict)
    expect(conflict.result).toBe("Still local")
    const own = { providerID: "duckai",
      messages: [{ role: "user", content: "Own title" }] }
    await hookOf("title", "duckai")(own)
    expect(own.result).toBe("Own title")
    const unnamed = { messages: [{ role: "user", content: "hi" }] }
    await hookOf("title", "duckai")(unnamed)
    expect(unnamed.result).toBeUndefined()
  })

  test("throwing identity/messages fields still answer locally", async () => {
    const { cleanup, hookOf } = await twoProviders()
    try {
      const badMessages = { providerID: "duckai",
        model: { providerID: "gemma" } }
      Object.defineProperty(badMessages, "messages", {
        get() { throw new Error(SECRET) } })
      await hookOf("title", "duckai")(badMessages)
      expect(badMessages.result).toBe("duckai")

      const badIdentity = { messages: [{ role: "user", content: "hi" }] }
      Object.defineProperty(badIdentity, "providerID", {
        get() { throw new Error(SECRET) } })
      await hookOf("title", "duckai")(badIdentity)
      expect(badIdentity.result).toBe("duckai")
    } finally { await cleanup() }
  })
})

describe("H77-1 conflict events are wrapped closed on the aisdk path", () => {
  test("both hook orders claim conflict; fetch refuses coded, never network", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      for (const order of [["duckai", "gemma"], ["gemma", "duckai"]]) {
        const opts = networkOpts()
        const evt = { options: opts, providerID: "duckai",
          model: { providerID: "gemma" } }
        for (const id of order) await sdkOf(id)(evt)
        expect(opts.__opencode2).toBe(`${order[1]}:conflict`)
        expect(opts.apiKey).not.toBe("real-account-key")
        expect(opts.maxRetries).toBe(0)
        const resp = await opts.fetch(
          "https://multiverse-browser.invalid/v1/chat/completions",
          { method: "POST", body: "{}" })
        expect(resp.status).toBe(502)
        const error = (await resp.json()).error
        expect(error.code).toBe("BROWSER_OPERATION_FAILED")
        expect(error.inner_stage).toBe("provider-identity-conflict")
        // Another hook may already have dispatched it: unknown,
        // never a not-dispatched claim a host could resend on.
        expect(error.dispatch_attempted).toBeNull()
        expect(error.dispatch_state).toBe("uncertain")
        expect(error.automatic_retry).toBe(false)
        expect(typeof error.next_step).toBe("string")
        expect(error.next_step.length).toBeGreaterThan(0)
      }
      // A conflict beside a foreign provider is refused the same
      // way, and the foreign ID is never echoed.
      const opts = networkOpts()
      await sdkOf("duckai")({ options: opts, providerID: "duckai",
        model: { providerID: SECRET } })
      expect(opts.__opencode2).toBe("duckai:conflict")
      expect(opts.maxRetries).toBe(0)
      const resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(resp.status).toBe(502)
      expect(JSON.stringify(await resp.json())).not.toContain(SECRET)
      expect(counters.network).toBe(0)
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
    } finally { await cleanup() }
  })

  test("purely foreign stays unwrapped; conflict overrides a prior claim", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      const foreign = networkOpts()
      const foreignFetch = foreign.fetch
      await sdkOf("duckai")({ options: foreign,
        providerID: "some-other-provider" })
      await sdkOf("gemma")({ options: foreign,
        providerID: "some-other-provider" })
      expect(foreign.fetch).toBe(foreignFetch)
      expect(foreign.__opencode2).toBeUndefined()
      expect(foreign.maxRetries).toBe(5)

      // Options first claimed normally, then reused by a conflict
      // event: the conflict refusal replaces the loader dispatch.
      const opts = networkOpts()
      await sdkOf("duckai")({ options: opts, providerID: "duckai" })
      expect(opts.__opencode2).toBe("duckai")
      await sdkOf("gemma")({ options: opts, providerID: "duckai",
        model: { providerID: "gemma" } })
      expect(opts.__opencode2).toBe("gemma:conflict")
      const resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(resp.status).toBe(502)
      expect((await resp.json()).error.inner_stage)
        .toBe("provider-identity-conflict")
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })

  test("later single-provider event re-wraps; unnamed reuse keeps refusal", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      const opts = networkOpts()
      await sdkOf("duckai")({ options: opts, providerID: "duckai",
        model: { providerID: "gemma" } })
      expect(opts.__opencode2).toBe("duckai:conflict")
      // Unnamed reuse cannot prove ownership: refusal stands.
      await sdkOf("gemma")({ options: opts })
      expect(opts.__opencode2).toBe("duckai:conflict")
      let resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(resp.status).toBe(502)
      // Naming exactly one provider re-wraps over the conflict claim
      // and dispatches through that provider's loader only.
      await sdkOf("gemma")({ options: opts, providerID: "gemma" })
      expect(opts.__opencode2).toBe("gemma")
      resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(resp.status).toBe(200)
      expect(await resp.json()).toEqual({ site: "gemma" })
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 1 })
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })

  test("disposed conflict still refuses dispatch-unknown, never not-sent", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    await cleanup()
    const opts = networkOpts()
    await sdkOf("duckai")({ options: opts, providerID: "duckai",
      model: { providerID: "gemma" } })
    await sdkOf("gemma")({ options: opts, providerID: "duckai",
      model: { providerID: "gemma" } })
    expect(opts.maxRetries).toBe(0)
    const resp = await opts.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: "{}" })
    expect(resp.status).toBe(502)
    const error = (await resp.json()).error
    expect(error.inner_stage).toBe("provider-identity-conflict")
    expect(error.dispatch_attempted).toBeNull()
    expect(error.automatic_retry).toBe(false)
    expect(counters.network).toBe(0)
    expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
  })

  test("pre-aborted conflict fetch rejects as abort, never network", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      const opts = networkOpts()
      await sdkOf("duckai")({ options: opts, providerID: "duckai",
        model: { providerID: "gemma" } })
      const controller = new AbortController()
      controller.abort()
      await expect(opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}", signal: controller.signal }))
        .rejects.toThrow()
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })
})
