import { test, expect } from "bun:test"
import { setup } from "../../opencode2.mjs"

// Cycle 49 / H48-2: a provider whose setup failed after some hooks were
// already registered must not retain a live http.request (or aisdk /
// authorize) path that still dispatches website turns, and after
// dispose no path may dispatch either. Refusals are exact:
// code + inner_stage + next_step, with dispatch_attempted:false only
// where non-dispatch is proven (the guard runs before the loader
// fetch is invoked).

function providerDouble(id, counters) {
  return async () => ({
    auth: {
      provider: id,
      methods: [{
        type: "oauth",
        label: "browser",
        authorize: async () => { counters.authorize++; return {} }
      }],
      loader: async () => ({
        fetch: async () => {
          counters.dispatch++
          return Response.json({ ok: true }, { status: 200 })
        }
      })
    },
    config: async (cfg) => {
      cfg.provider = { [id]: { name: id, models: {} } }
    },
    dispose() { counters.dispose++ }
  })
}

function fakeCtx({ failAisdkFor = null, active } = {}) {
  const calls = { hooks: [], methods: [] }
  const ctx = {
    options: {},
    location: { directory: "/tmp/fixture-work", project: { directory: "/tmp/fixture-work", canonical: "/tmp/fixture-work" } },
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id, name: id }),
        method: { update: (m) => calls.methods.push(m) }
      }),
      connection: {
        active: active ?? (async (id) => ({
          type: "oauth",
          metadata: { v1: { type: "oauth", access: `profile-${id}`, refresh: `browser:${id}` } }
        }))
      }
    },
    provider: {
      transform: async (fn) => fn({ add() {} }),
      reload: async () => {}
    },
    model: { reload: async () => {} },
    session: {
      hook: async (name, cb, opts) => {
        calls.hooks.push({ name, cb, opts })
        return { dispose: async () => {} }
      }
    },
    aisdk: {
      hook: async (name, cb, opts) => {
        // Model a host that registers the callback and only then
        // reports the registration as failed: the callback stays
        // reachable even though setupPlugin throws.
        calls.hooks.push({ name: `aisdk:${name}`, cb, opts })
        if (opts?.providerID === failAisdkFor)
          throw new Error("host registration failed")
      }
    },
    event: { subscribe: async function* () {} }
  }
  return { ctx, calls }
}

const hookOf = (calls, name, providerID) =>
  calls.hooks.find((h) => h.name === name && h.opts?.providerID === providerID)

const primaryEvent = () => ({
  sessionID: "ses_fixture1",
  kind: "primary",
  request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "ui-model", messages: [{ role: "user", content: "hi" }] })
  }),
  response: undefined
})

async function expectExactRefusal(response, innerStage) {
  expect(response).toBeInstanceOf(Response)
  expect(response.status).toBe(502)
  const error = (await response.json()).error
  expect(error.code).toBe("BROWSER_RUNTIME_CLOSED")
  expect(error.inner_stage).toBe(innerStage)
  expect(error.dispatch_attempted).toBe(false)
  expect(error.automatic_retry).toBe(false)
  expect(typeof error.next_step).toBe("string")
  expect(error.next_step.length).toBeGreaterThan(0)
  return error
}

test("setup-FAILED provider keeps no live dispatch path; healthy provider still works", async () => {
  const broken = { authorize: 0, dispatch: 0, dispose: 0 }
  const healthy = { authorize: 0, dispatch: 0, dispose: 0 }
  const { ctx, calls } = fakeCtx({ failAisdkFor: "duckai" })
  const cleanup = await setup(ctx, {
    Broken: providerDouble("duckai", broken),
    Healthy: providerDouble("gemma", healthy)
  })
  try {
    expect(broken.dispose).toBe(1)
    // http.request was registered before the failure: it must refuse
    // exactly and never dispatch a website turn.
    const evt = primaryEvent()
    await hookOf(calls, "http.request", "duckai").cb(evt)
    await expectExactRefusal(evt.response, "provider-setup-failed")
    expect(broken.dispatch).toBe(0)
    // The aisdk fallback callback the host retained is equally dead.
    const sdkOpts = { baseURL: "https://multiverse-browser.invalid/v1" }
    await hookOf(calls, "aisdk:sdk", "duckai").cb({ options: sdkOpts })
    const sdkResponse = await sdkOpts.fetch(
      "https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: "{}" })
    await expectExactRefusal(sdkResponse, "provider-setup-failed")
    expect(broken.dispatch).toBe(0)
    // Sign-in for the failed provider must not run either.
    const method = calls.methods.find((m) => m.integrationID === "duckai")
    await expect(method.authorize({})).rejects.toThrow(/BROWSER_RUNTIME_CLOSED/)
    expect(broken.authorize).toBe(0)
    // Auxiliary hooks of the failed provider are inert.
    const retry = { decision: { retry: true } }
    await hookOf(calls, "retry", "duckai").cb(retry)
    expect(retry.decision).toEqual({ retry: true })
    const title = { messages: [{ role: "user", content: "hello" }] }
    await hookOf(calls, "title", "duckai").cb(title)
    expect(title.result).toBeUndefined()
    const model = { sessionID: "ses_fixture1", agent: "planner", headers: {} }
    await hookOf(calls, "model.request", "duckai").cb(model)
    expect(model.headers).toEqual({})
    // The healthy provider is unaffected and still dispatches.
    const ok = primaryEvent()
    await hookOf(calls, "http.request", "gemma").cb(ok)
    expect(ok.response.status).toBe(200)
    expect(healthy.dispatch).toBe(1)
  } finally { await cleanup() }
})

test("after dispose, http.request, aisdk fetch and authorize never dispatch", async () => {
  const counters = { authorize: 0, dispatch: 0, dispose: 0 }
  const { ctx, calls } = fakeCtx()
  const cleanup = await setup(ctx, { Only: providerDouble("duckai", counters) })
  const ok = primaryEvent()
  await hookOf(calls, "http.request", "duckai").cb(ok)
  expect(ok.response.status).toBe(200)
  expect(counters.dispatch).toBe(1)
  await cleanup()
  expect(counters.dispose).toBe(1)
  const evt = primaryEvent()
  await hookOf(calls, "http.request", "duckai").cb(evt)
  await expectExactRefusal(evt.response, "provider-disposed")
  expect(counters.dispatch).toBe(1)
  const sdkOpts = { baseURL: "https://multiverse-browser.invalid/v1" }
  await hookOf(calls, "aisdk:sdk", "duckai").cb({ options: sdkOpts })
  const sdkResponse = await sdkOpts.fetch(
    "https://multiverse-browser.invalid/v1/chat/completions",
    { method: "POST", body: "{}" })
  await expectExactRefusal(sdkResponse, "provider-disposed")
  expect(counters.dispatch).toBe(1)
  const method = calls.methods.find((m) => m.integrationID === "duckai")
  await expect(method.authorize({})).rejects.toThrow(/BROWSER_RUNTIME_CLOSED/)
  expect(counters.authorize).toBe(0)
  const retry = { decision: { retry: true } }
  await hookOf(calls, "retry", "duckai").cb(retry)
  expect(retry.decision).toEqual({ retry: true })
  const title = { messages: [{ role: "user", content: "hello" }] }
  await hookOf(calls, "title", "duckai").cb(title)
  expect(title.result).toBeUndefined()
})

test("dispose landing while the loader is still building prevents dispatch", async () => {
  const counters = { authorize: 0, dispatch: 0, dispose: 0 }
  let releaseActive
  let activeCalls = 0
  const active = () => {
    activeCalls++
    return new Promise((resolve) => { releaseActive = () => resolve({
      type: "oauth",
      metadata: { v1: { type: "oauth", access: "profile-duckai", refresh: "browser:duckai" } }
    }) })
  }
  const { ctx, calls } = fakeCtx({ active })
  const cleanup = await setup(ctx, { Only: providerDouble("duckai", counters) })
  const evt = primaryEvent()
  const pending = hookOf(calls, "http.request", "duckai").cb(evt)
  // Wait until the request is parked inside loader construction.
  for (let i = 0; i < 100 && activeCalls === 0; i++)
    await new Promise((r) => setTimeout(r, 1))
  expect(activeCalls).toBeGreaterThan(0)
  await cleanup()
  releaseActive()
  await pending
  await expectExactRefusal(evt.response, "provider-disposed")
  expect(counters.dispatch).toBe(0)
})
