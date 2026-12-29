import { test, expect } from "bun:test"
import { setup } from "../../opencode2.mjs"

// Cycle 58 / H57-5: the OpenCode 2.x http.request gate refused only a
// truthy non-"primary" kind, so an auxiliary request whose kind was
// missing, empty or otherwise falsy fell through to the loader fetch
// and dispatched a real website chat turn. Only an exact "primary"
// kind may dispatch; every auxiliary, missing or malformed kind must
// refuse exactly (code + inner_stage + next_step,
// dispatch_attempted:false) with zero loader invocations, and the raw
// kind value is never echoed unless it is a bounded safe token.

function providerDouble(id, counters) {
  return async () => ({
    auth: {
      provider: id,
      methods: [{
        type: "oauth",
        label: "browser",
        authorize: async () => ({})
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
    dispose() {}
  })
}

function fakeCtx() {
  const calls = { hooks: [] }
  const ctx = {
    options: {},
    location: { directory: "/tmp/fixture-work", project: { directory: "/tmp/fixture-work", canonical: "/tmp/fixture-work" } },
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id, name: id }),
        method: { update() {} }
      }),
      connection: {
        active: async (id) => ({
          type: "oauth",
          metadata: { v1: { type: "oauth", access: `profile-${id}`, refresh: `browser:${id}` } }
        })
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
        calls.hooks.push({ name: `aisdk:${name}`, cb, opts })
      }
    },
    event: { subscribe: async function* () {} }
  }
  return { ctx, calls }
}

const eventOf = (kind) => ({
  sessionID: "ses_fixture1",
  ...(kind === "__absent__" ? {} : { kind }),
  request: new Request("https://multiverse-browser.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "ui-model", messages: [{ role: "user", content: "hi" }] })
  }),
  response: undefined
})

async function withHook(fn) {
  const counters = { dispatch: 0 }
  const { ctx, calls } = fakeCtx()
  const cleanup = await setup(ctx, { Only: providerDouble("duckai", counters) })
  try {
    const hook = calls.hooks.find(
      (h) => h.name === "http.request" && h.opts?.providerID === "duckai")
    expect(hook).toBeDefined()
    await fn(hook, counters)
  } finally { await cleanup() }
}

async function expectAuxRefusal(hook, counters, kind, kindState, requestKind) {
  const before = counters.dispatch
  const evt = eventOf(kind)
  await hook.cb(evt)
  expect(counters.dispatch).toBe(before)
  expect(evt.response).toBeInstanceOf(Response)
  expect(evt.response.status).toBe(400)
  const error = (await evt.response.json()).error
  expect(error.code).toBe("BROWSER_UNSUPPORTED_PARAMETER")
  expect(error.inner_stage).toBe("auxiliary-request")
  expect(error.dispatch_attempted).toBe(false)
  expect(error.automatic_retry).toBe(false)
  expect(error.request_kind_state).toBe(kindState)
  expect(error.request_kind).toBe(requestKind)
  expect(error.message).toContain("no browser message was sent")
  expect(typeof error.next_step).toBe("string")
  expect(error.next_step.length).toBeGreaterThan(0)
  return error
}

test("H57-5: missing or falsy kind never dispatches a website turn", async () => {
  await withHook(async (hook, counters) => {
    for (const kind of ["__absent__", undefined, null, "", 0, false, Number.NaN])
      await expectAuxRefusal(hook, counters, kind, "missing", null)
    expect(counters.dispatch).toBe(0)
  })
})

test("H57-5: malformed kind never dispatches and is never echoed raw", async () => {
  await withHook(async (hook, counters) => {
    const secret = "do-not-echo-this-kind-value"
    const malformed = [
      "Primary", " primary", "primary ", "primary\n", 42, true,
      { toString: () => secret }, [secret], Symbol(secret),
      "x".repeat(200), `kind-${secret}-with spaces`
    ]
    for (const kind of malformed) {
      const error = await expectAuxRefusal(hook, counters, kind, "invalid", null)
      expect(JSON.stringify(error)).not.toContain(secret)
    }
    expect(counters.dispatch).toBe(0)
  })
})

test("H57-5: auxiliary kinds refuse exactly, compaction stays host-local", async () => {
  await withHook(async (hook, counters) => {
    for (const kind of ["compaction", "title", "generate", "unknown-kind"]) {
      const error = await expectAuxRefusal(
        hook, counters, kind, "auxiliary", kind)
      if (kind === "compaction") {
        expect(error.message).toContain("host-local")
        expect(error.next_step).toContain("summarize locally")
      } else {
        expect(error.next_step).toContain("primary")
      }
    }
    expect(counters.dispatch).toBe(0)
  })
})

test("H57-5: exact primary kind still dispatches exactly once", async () => {
  await withHook(async (hook, counters) => {
    const evt = eventOf("primary")
    await hook.cb(evt)
    expect(counters.dispatch).toBe(1)
    expect(evt.response).toBeInstanceOf(Response)
    expect(evt.response.status).toBe(200)
    expect(await evt.response.json()).toEqual({ ok: true })
  })
})

test("H57-5: a foreign provider event is left untouched", async () => {
  await withHook(async (hook, counters) => {
    const evt = { ...eventOf("compaction"), providerID: "someone-else" }
    await hook.cb(evt)
    expect(evt.response).toBeUndefined()
    expect(counters.dispatch).toBe(0)
  })
})
