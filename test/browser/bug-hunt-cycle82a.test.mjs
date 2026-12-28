// Bug-hunt cycle 82 fixer lane A regressions (H81-14, H81-15, H81-16):
// - H81-14: an unnamed OpenCode 2.x http.request event fired
//   through every provider hook dispatched the same primary turn
//   through every live provider (duplicate send to several sites,
//   last response winning). The first hook now claims the event;
//   later hooks await that handling and never dispatch again, a
//   live provider may take over a provably-undispatched
//   closed/refused claim, and an event later naming one provider
//   after a sibling dispatched it unnamed gets the coded
//   provider-identity-conflict 502 instead of a second dispatch
//   or the sibling's answer.
// - H81-15: aisdk options claimed by a MaxRouter provider (unnamed
//   or conflict) and then reused naming a foreign provider stayed
//   wrapped, dispatching the foreign turn through a MaxRouter
//   loader. A truly foreign event now restores the exact pre-wrap
//   fetch/apiKey/maxRetries and drops the claim (fail-closed
//   conflict refusal when no snapshot exists), while a
//   sibling-named event still re-wraps to its owner untouched by
//   the other hooks.
// - H81-16: account removal forgot the legacy connection pointer
//   only after the registry removal committed, so a forget
//   failure threw with the slot removed and the pointer in place
//   and the next legacy merge resurrected the removed account
//   (mapping-marker clear never ran). The pointer is now
//   forgotten before the registry commit, after the
//   active-account refusal check: a forget failure removes
//   nothing, and a later registry failure leaves the account in
//   the registry with nothing to resurrect or duplicate.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setup } from "../../opencode2.mjs"
import { AccountManagement } from "../../src/browser/account-management.mjs"
import { AccountRegistryStore } from "../../src/browser/accounts.mjs"
import {
  rememberPreservedMappingProfile
} from "../../src/browser/profiles.mjs"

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

async function providers(sites) {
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
  const doubles = {}
  for (const site of sites)
    doubles[site === "duckai" ? "Duck" : "Gemma"] =
      providerDouble(site, counters)
  const cleanup = await setup(ctx, doubles, {})
  const hookOf = (name, id) =>
    hooks.find((h) => h.name === name && h.opts.providerID === id).cb
  const httpHooks = () => hooks.filter((h) => h.name === "http.request")
  const sdkOf = (id) => sdk.find((s) => s.opts.providerID === id).cb
  const networkOpts = () => ({
    baseURL: "https://multiverse-browser.invalid/v1",
    apiKey: "real-account-key",
    maxRetries: 5,
    fetch: async () => {
      counters.network++
      return Response.json({ site: "foreign-network" })
    },
  })
  return { counters, hooks, sdk, cleanup, hookOf, httpHooks, sdkOf, networkOpts }
}
const twoProviders = () => providers(["duckai", "gemma"])
const primaryEvent = (extra = {}) => ({
  kind: "primary",
  request: new Request(
    "https://multiverse-browser.invalid/v1/chat/completions",
    { method: "POST", body: "{}" }),
  ...extra,
})

describe("H81-14 unnamed http.request dispatches exactly once", () => {
  test("sequential fire through every hook: first claim wins", async () => {
    const { counters, cleanup, httpHooks } = await twoProviders()
    try {
      const evt = primaryEvent()
      for (const h of httpHooks()) await h.cb(evt)
      expect(counters.dispatch).toEqual({ duckai: 1, gemma: 0 })
      expect(evt.response.status).toBe(200)
      expect(await evt.response.json()).toEqual({ site: "duckai" })
    } finally { await cleanup() }
  })

  test("concurrent fire through every hook: still one dispatch", async () => {
    const { counters, cleanup, httpHooks } = await twoProviders()
    try {
      const evt = primaryEvent()
      await Promise.all(httpHooks().map((h) => h.cb(evt)))
      expect(counters.dispatch).toEqual({ duckai: 1, gemma: 0 })
      expect(await evt.response.json()).toEqual({ site: "duckai" })
    } finally { await cleanup() }
  })

  test("named event through every hook dispatches only its owner", async () => {
    const { counters, cleanup, hookOf } = await twoProviders()
    try {
      for (const order of [["duckai", "gemma"], ["gemma", "duckai"]]) {
        const evt = primaryEvent({ providerID: "gemma" })
        for (const id of order) await hookOf("http.request", id)(evt)
        expect(await evt.response.json()).toEqual({ site: "gemma" })
      }
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 2 })
    } finally { await cleanup() }
  })

  test("unnamed dispatch then named reuse: conflict, no second send", async () => {
    const { counters, cleanup, hookOf } = await twoProviders()
    try {
      const evt = primaryEvent()
      await hookOf("http.request", "duckai")(evt)
      expect(await evt.response.clone().json()).toEqual({ site: "duckai" })
      evt.providerID = "gemma"
      await hookOf("http.request", "gemma")(evt)
      await hookOf("http.request", "duckai")(evt)
      expect(counters.dispatch).toEqual({ duckai: 1, gemma: 0 })
      expect(evt.response.status).toBe(502)
      const error = (await evt.response.json()).error
      expect(error.inner_stage).toBe("provider-identity-conflict")
      expect(error.dispatch_attempted).toBeNull()
      expect(error.automatic_retry).toBe(false)
    } finally { await cleanup() }
  })

  test("auxiliary unnamed event refuses once, never dispatches", async () => {
    const { counters, cleanup, httpHooks } = await twoProviders()
    try {
      const evt = primaryEvent({ kind: "compaction" })
      for (const h of httpHooks()) await h.cb(evt)
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
      expect(evt.response.status).toBe(400)
      expect((await evt.response.json()).error.dispatch_attempted)
        .toBe(false)
    } finally { await cleanup() }
  })

  test("disposed claim refuses; a live sibling takes it over", async () => {
    const dead = await providers(["duckai"])
    await dead.cleanup()
    const live = await providers(["gemma"])
    try {
      const evt = primaryEvent()
      await dead.hookOf("http.request", "duckai")(evt)
      expect(evt.response.status).toBe(502)
      expect(dead.counters.dispatch.duckai).toBe(0)
      await live.hookOf("http.request", "gemma")(evt)
      expect(live.counters.dispatch.gemma).toBe(1)
      expect(await evt.response.json()).toEqual({ site: "gemma" })
      // The dead hook firing again after the takeover cannot
      // overwrite the live dispatch or send again.
      await dead.hookOf("http.request", "duckai")(evt)
      expect(live.counters.dispatch.gemma).toBe(1)
    } finally { await live.cleanup() }
  })
})

describe("H81-15 aisdk claim does not stay wrapped for a foreign provider", () => {
  test("unnamed claim then foreign reuse restores the SDK options", async () => {
    const { counters, cleanup, sdk, networkOpts } = await twoProviders()
    try {
      const opts = networkOpts()
      const originalFetch = opts.fetch
      for (const s of sdk) await s.cb({ options: opts })
      expect(opts.__opencode2).toBe("duckai")
      expect(opts.fetch).not.toBe(originalFetch)
      for (const s of sdk)
        await s.cb({ options: opts, providerID: "some-other-provider" })
      expect(opts.__opencode2).toBeUndefined()
      expect(opts.fetch).toBe(originalFetch)
      expect(opts.apiKey).toBe("real-account-key")
      expect(opts.maxRetries).toBe(5)
      const resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(await resp.json()).toEqual({ site: "foreign-network" })
      expect(counters.network).toBe(1)
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
      // Restored options can be claimed again by a later event.
      for (const s of sdk) await s.cb({ options: opts })
      expect(opts.__opencode2).toBe("duckai")
      const again = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(await again.json()).toEqual({ site: "duckai" })
      expect(counters.dispatch).toEqual({ duckai: 1, gemma: 0 })
    } finally { await cleanup() }
  })

  test("named and conflict claims also restore for a foreign event", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      for (const claimEvent of [
        { providerID: "gemma" },
        { providerID: "duckai", model: { providerID: "gemma" } },
      ]) {
        const opts = networkOpts()
        const originalFetch = opts.fetch
        await sdkOf("duckai")({ options: opts, ...claimEvent })
        await sdkOf("gemma")({ options: opts, ...claimEvent })
        expect(opts.fetch).not.toBe(originalFetch)
        await sdkOf("duckai")({ options: opts,
          providerID: "some-other-provider" })
        await sdkOf("gemma")({ options: opts,
          providerID: "some-other-provider" })
        expect(opts.__opencode2).toBeUndefined()
        expect(opts.fetch).toBe(originalFetch)
        expect(opts.apiKey).toBe("real-account-key")
        expect(opts.maxRetries).toBe(5)
      }
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })

  test("sibling-named reuse re-wraps to the owner, never unwraps", async () => {
    const { counters, cleanup, sdk, networkOpts } = await twoProviders()
    try {
      for (const order of [sdk, [...sdk].reverse()]) {
        const opts = networkOpts()
        for (const s of sdk) await s.cb({ options: opts })
        expect(opts.__opencode2).toBe("duckai")
        for (const s of order)
          await s.cb({ options: opts, providerID: "gemma" })
        expect(opts.__opencode2).toBe("gemma")
        expect(opts.maxRetries).toBe(0)
        const resp = await opts.fetch(
          "https://multiverse-browser.invalid/v1/chat/completions",
          { method: "POST", body: "{}" })
        expect(await resp.json()).toEqual({ site: "gemma" })
      }
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 2 })
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })

  test("claim without a snapshot fails closed for a foreign event", async () => {
    const { counters, cleanup, sdkOf, networkOpts } = await twoProviders()
    try {
      const opts = networkOpts()
      opts.__opencode2 = "duckai"
      await sdkOf("duckai")({ options: opts,
        providerID: "some-other-provider" })
      expect(opts.maxRetries).toBe(0)
      expect(opts.apiKey).not.toBe("real-account-key")
      const resp = await opts.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: "{}" })
      expect(resp.status).toBe(502)
      const error = (await resp.json()).error
      expect(error.inner_stage).toBe("provider-identity-conflict")
      expect(error.dispatch_attempted).toBeNull()
      expect(counters.dispatch).toEqual({ duckai: 0, gemma: 0 })
      expect(counters.network).toBe(0)
    } finally { await cleanup() }
  })
})

async function accountFixture({ forgetConnection }) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle82a-"))
  const browser = join(root, "browser")
  const legacyProfile = randomUUID()
  await mkdir(join(browser, "gemma", legacyProfile), { recursive: true })
  await rememberPreservedMappingProfile("gemma", legacyProfile,
    { root: browser })
  const connections = { gemma: legacyProfile }
  const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
  const management = new AccountManagement({
    store,
    connections: () => connections,
    forgetConnection,
    profileRoot: browser,
  })
  await management.add("gemma", { label: "Work" })
  await management.setActive("gemma", 2)
  const slots = async () =>
    (await management.list("gemma")).sites[0].accounts.map((a) => a.slot)
  const marker = () => readFile(
    join(browser, "gemma", "mapping-profile.json"), "utf8")
    .catch((error) => error.code)
  return { root, browser, legacyProfile, connections, store,
    management, slots, marker }
}

describe("H81-16 forgetConnection failure cannot resurrect a removed account", () => {
  test("forget failure refuses the removal; nothing is removed", async () => {
    const fx = await accountFixture({
      forgetConnection: async () => {
        throw Object.assign(new Error("CONNECTIONS_UNWRITABLE: disk full"),
          { code: "CONNECTIONS_UNWRITABLE" })
      },
    })
    try {
      expect(await fx.slots()).toEqual([1, 2])
      let thrown = null
      try {
        await fx.management.remove("gemma", 1,
          { confirm: true, profileDisposition: "retain" })
      } catch (error) { thrown = error }
      expect(thrown?.code).toBe("CONNECTIONS_UNWRITABLE")
      expect(thrown?.innerStage).toBe("account-remove-forget-connection")
      expect(typeof thrown?.nextStep).toBe("string")
      // The account was not removed, so the next legacy merge has
      // nothing to resurrect and the marker still names its
      // (still registered) profile.
      expect(await fx.slots()).toEqual([1, 2])
      expect(await fx.marker()).toContain(fx.legacyProfile)
    } finally { await rm(fx.root, { recursive: true, force: true }) }
  })

  test("successful forget then removal stays removed after merge", async () => {
    let fx
    fx = await accountFixture({
      forgetConnection: async (siteId, profileId) => {
        if (fx.connections[siteId] === profileId)
          delete fx.connections[siteId]
      },
    })
    try {
      const removed = await fx.management.remove("gemma", 1,
        { confirm: true, profileDisposition: "retain" })
      expect(removed.connectionForgotten).toBe(true)
      expect(removed.mappingMarkerCleared).toBe(true)
      expect(await fx.slots()).toEqual([2])
      expect(await fx.marker()).toBe("ENOENT")
    } finally { await rm(fx.root, { recursive: true, force: true }) }
  })

  test("active account refuses before the pointer is forgotten", async () => {
    let forgetCalls = 0
    const fx = await accountFixture({
      forgetConnection: async () => { forgetCalls++ },
    })
    try {
      await fx.management.setActive("gemma", 1)
      let thrown = null
      try {
        await fx.management.remove("gemma", 1,
          { confirm: true, profileDisposition: "retain" })
      } catch (error) { thrown = error }
      expect(thrown?.code).toBe("ACCOUNT_ACTIVE")
      expect(forgetCalls).toBe(0)
      expect(fx.connections.gemma).toBe(fx.legacyProfile)
      expect(await fx.slots()).toEqual([1, 2])
    } finally { await rm(fx.root, { recursive: true, force: true }) }
  })

  test("registry failure after forget leaves the account registered once", async () => {
    let fx
    fx = await accountFixture({
      forgetConnection: async (siteId, profileId) => {
        if (fx.connections[siteId] === profileId)
          delete fx.connections[siteId]
      },
    })
    try {
      const realRemove = fx.store.remove.bind(fx.store)
      fx.store.remove = async () => {
        throw Object.assign(new Error("ACCOUNT_REGISTRY_UNAVAILABLE"),
          { code: "ACCOUNT_REGISTRY_UNAVAILABLE" })
      }
      let thrown = null
      try {
        await fx.management.remove("gemma", 1,
          { confirm: true, profileDisposition: "retain" })
      } catch (error) { thrown = error }
      expect(thrown?.code).toBe("ACCOUNT_REGISTRY_UNAVAILABLE")
      fx.store.remove = realRemove
      // Still registered exactly once: no resurrection, no
      // duplicate slot from the (now forgotten) legacy pointer.
      expect(await fx.slots()).toEqual([1, 2])
    } finally { await rm(fx.root, { recursive: true, force: true }) }
  })
})
