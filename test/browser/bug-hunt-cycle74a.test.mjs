// Bug-hunt cycle 74 fixer lane A (hosts): H73-1 + H73-2.
// H73-1: an http.request event naming this provider beside another
// provider was treated as purely foreign and returned with
// event.response unset, so the host could dispatch a real network
// request to the .invalid dummy base. A conflicting event must get a
// coded 502 dispatch-unknown response (another hook may already have
// dispatched it), and no throw or non-Response path may leave the
// response unset either. A purely foreign event stays untouched.
// H73-2: benign identity fields in index.mjs scopeOf masked router
// evidence carried beside them (entry/alias-container label, fullName,
// router/orchestratorChosen flags, kind, name, value), projecting a
// router row as a named L4 tool-eligible model. Router evidence from
// every container must win; malformed evidence fails closed.
// Fixture evidence only; no live site/browser/Windows claim.
import { describe, expect, test } from "bun:test"
import { setup } from "../../opencode2.mjs"
import { projectModelRecords } from "../../index.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"

// ---- H73-1 harness ----------------------------------------------------

function providerDouble(id, counters, fetchImpl) {
  return async () => ({
    auth: {
      provider: id,
      methods: [{ type: "oauth", label: "browser",
        authorize: async () => ({}) }],
      loader: async () => ({
        fetch: async (...args) => {
          counters.dispatch++
          return fetchImpl ? fetchImpl(...args)
            : Response.json({ ok: true }, { status: 200 })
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
    location: { directory: "/tmp/fixture-work",
      project: { directory: "/tmp/fixture-work",
        canonical: "/tmp/fixture-work" } },
    integration: {
      transform: async (fn) => fn({
        update: (id, cb) => cb({ id, name: id }),
        method: { update() {} }
      }),
      connection: {
        active: async (id) => ({
          type: "oauth",
          metadata: { v1: { type: "oauth",
            access: `profile-${id}`, refresh: `browser:${id}` } }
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

const request = () => new Request(
  "https://multiverse-browser.invalid/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "ui-model",
      messages: [{ role: "user", content: "hi" }] })
  })

async function withHook(fn, fetchImpl) {
  const counters = { dispatch: 0 }
  const { ctx, calls } = fakeCtx()
  const cleanup = await setup(ctx,
    { Only: providerDouble("duckai", counters, fetchImpl) })
  try {
    const hook = calls.hooks.find(
      (h) => h.name === "http.request" && h.opts?.providerID === "duckai")
    expect(hook).toBeDefined()
    await fn(hook, counters)
  } finally { await cleanup() }
}

describe("H73-1 conflicting provider event never leaves response unset", () => {
  test("conflicting named providers get coded 502 dispatch-unknown", async () => {
    await withHook(async (hook, counters) => {
      const secret = "foreign-secret-provider-id"
      const conflicts = [
        { providerID: "duckai", model: { providerID: secret } },
        { providerID: secret, model: { providerID: "duckai" } },
        // A sibling MaxRouter site beside this provider conflicts too:
        // neither hook may leave the event for the .invalid base.
        { providerID: "duckai", model: { providerID: "gemma" } },
        { providerID: "gemma", model: { providerID: "duckai" } }
      ]
      for (const named of conflicts) {
        const evt = { sessionID: "ses_fixture1", kind: "primary",
          request: request(), response: undefined, ...named }
        await hook.cb(evt)
        expect(evt.response).toBeInstanceOf(Response)
        expect(evt.response.status).toBe(502)
        const error = (await evt.response.json()).error
        expect(error.code).toBe("BROWSER_OPERATION_FAILED")
        expect(error.inner_stage).toBe("provider-identity-conflict")
        // Another hook may already have dispatched it: unknown, never
        // a false not-dispatched claim a host could resend on.
        expect(error.dispatch_attempted).toBeNull()
        expect(error.dispatch_state).toBe("uncertain")
        expect(error.automatic_retry).toBe(false)
        expect(typeof error.next_step).toBe("string")
        expect(error.next_step.length).toBeGreaterThan(0)
        expect(JSON.stringify(error)).not.toContain(secret)
      }
      expect(counters.dispatch).toBe(0)
    })
  })

  test("purely foreign event stays untouched; own primary still answers", async () => {
    await withHook(async (hook, counters) => {
      const foreign = { sessionID: "ses_fixture1", kind: "primary",
        providerID: "some-other-provider",
        model: { providerID: "some-other-provider" },
        request: request(), response: undefined }
      await hook.cb(foreign)
      expect(foreign.response).toBeUndefined()
      expect(counters.dispatch).toBe(0)

      const own = { sessionID: "ses_fixture1", kind: "primary",
        providerID: "duckai", model: { providerID: "duckai" },
        request: request(), response: undefined }
      await hook.cb(own)
      expect(own.response).toBeInstanceOf(Response)
      expect(own.response.status).toBe(200)
      expect(counters.dispatch).toBe(1)
    })
  })

  test("a throw while reading the event still substitutes a 502", async () => {
    await withHook(async (hook, counters) => {
      const secret = "do-not-echo-this-throw"
      const throwingProvider = { sessionID: "ses_fixture1",
        kind: "primary", request: request(), response: undefined }
      Object.defineProperty(throwingProvider, "providerID", {
        get() { throw new Error(secret) } })
      await hook.cb(throwingProvider)
      expect(throwingProvider.response).toBeInstanceOf(Response)
      expect(throwingProvider.response.status).toBe(502)
      let error = (await throwingProvider.response.json()).error
      expect(error.code).toBe("BROWSER_OPERATION_FAILED")
      expect(error.dispatch_attempted).toBeNull()
      expect(error.automatic_retry).toBe(false)
      expect(typeof error.inner_stage).toBe("string")
      expect(typeof error.next_step).toBe("string")
      expect(JSON.stringify(error)).not.toContain(secret)

      const throwingKind = { sessionID: "ses_fixture1",
        providerID: "duckai", request: request(), response: undefined }
      Object.defineProperty(throwingKind, "kind", {
        get() { throw new Error(secret) } })
      await hook.cb(throwingKind)
      expect(throwingKind.response).toBeInstanceOf(Response)
      expect(throwingKind.response.status).toBe(502)
      error = (await throwingKind.response.json()).error
      expect(error.dispatch_attempted).toBeNull()
      expect(JSON.stringify(error)).not.toContain(secret)
      expect(counters.dispatch).toBe(0)
    })
  })

  test("non-Response loader result still substitutes a 502", async () => {
    await withHook(async (hook, counters) => {
      const evt = { sessionID: "ses_fixture1", kind: "primary",
        providerID: "duckai", request: request(), response: undefined }
      await hook.cb(evt)
      expect(evt.response).toBeInstanceOf(Response)
      expect(evt.response.status).toBe(502)
      const error = (await evt.response.json()).error
      expect(error.dispatch_attempted).toBeNull()
      expect(counters.dispatch).toBe(1)
    }, async () => ({ not: "a response" }))
  })
})

// ---- H73-2 ------------------------------------------------------------

const NOW = Date.now()
const flags = {
  level: 4, listed: true, selectable: true, answers: true,
  continues: true, toolMarker: true, codingLoop: false,
  toolCallClaim: true, codingAgentClaim: false,
  repairAssisted: false, expiresAt: NOW + 3_600_000,
}
const ident = createModelIdentity({ site: "arena", mode: "Chat",
  modality: "Text", value: "opaque-1", name: "Named Model" })
const arenaRow = (identityExtra = {}, entryExtra = {}) => ({
  id: ident.id, name: "Named Model", tool_call: true,
  tested: flags, modelTestFlags: flags,
  identity: { site: "arena", mode: "Chat", modality: "Text",
    provider: null, value: "opaque-1", ...identityExtra },
  ...entryExtra,
})

describe("H73-2 benign identity fields never mask router evidence", () => {
  test("router evidence beside benign identity fields projects as router", () => {
    const masked = [
      arenaRow({ label: "Named Model" }, { label: "Arena Router" }),
      arenaRow({ fullName: "Named Model" },
        { fullName: "Arena Router" }),
      arenaRow({ router: false }, { router: true }),
      arenaRow({ orchestratorChosen: false },
        { orchestratorChosen: true }),
      arenaRow({ kind: "named" }, { kind: "router" }),
      arenaRow({ name: "Arena Router" }),
      arenaRow({ label: "Named Model" },
        { scope: { kind: "router" } }),
      arenaRow({ label: "Named Model" },
        { modelIdentity: { label: "Arena Router" } }),
    ]
    for (const row of masked) {
      const [projected] = projectModelRecords([row], "arena", NOW)
      expect(projected).toBeDefined()
      expect(projected.kind).toBe("router")
      expect(projected.orchestratorChosen).toBe(true)
      expect(projected.tool_call).toBe(false)
    }
  })

  test("malformed or conflicting masked evidence fails closed", () => {
    const bad = [
      // Non-boolean flag hidden behind a benign boolean.
      arenaRow({ router: false }, { router: "true" }),
      arenaRow({ orchestratorChosen: false },
        { orchestratorChosen: 1 }),
      // Non-string label hidden behind a benign label.
      arenaRow({ label: "Named Model" }, { label: 42 }),
      // A named-kind claim beside a router flag is a conflict, never
      // a fabricated named L4 row.
      arenaRow({ kind: "named" }, { router: true }),
      arenaRow({ kind: "named" }, { label: "Arena Router" }),
      // H77-15 (2c0ce750): a contradictory value in another
      // container is an identity conflict, not router evidence
      // to merge -- the row fails closed instead of projecting.
      arenaRow({}, { value: "arena-router" }),
    ]
    for (const row of bad)
      expect(projectModelRecords([row], "arena", NOW)).toEqual([])
  })

  test("genuinely named row keeps its L4 claim and re-projects", () => {
    const [row] = projectModelRecords(
      [arenaRow({ label: "Named Model", router: false,
        orchestratorChosen: false, kind: "named" })], "arena", NOW)
    expect(row.kind).toBe("named")
    expect(row.tool_call).toBe(true)
    const [again] = projectModelRecords([row], "arena", NOW)
    expect(again.kind).toBe("named")
    expect(again.tool_call).toBe(true)
  })
})
