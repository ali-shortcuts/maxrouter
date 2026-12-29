// Gemma chat events in the canonical bug monitor, through every
// provider route: isolated runtime turn particles carry the exact
// model identity, the guest-quota gate is named as a gate, and the
// existing-browser provider route records chat started/terminal
// events instead of leaving the timeline blank. No prompt or answer
// content may ride any event.
import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  sanitizeTurnEvent, createTurnEventRecorder, readBugEvents
} from "../../src/browser/bug-monitor.mjs"
import { GemmaPlugin } from "../../index.mjs"

const MODEL_ID = "ui2-1a5f687efad7a1c6d7b8493d33e80f40"

async function withMonitorRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "oma-gemma-events-"))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  const previousMonitor = process.env.MAXROUTER_BUG_MONITOR
  process.env.MAXROUTER_BROWSER_DIR = root
  delete process.env.MAXROUTER_BUG_MONITOR
  try { return await fn(root) } finally {
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    if (previousMonitor === undefined) delete process.env.MAXROUTER_BUG_MONITOR
    else process.env.MAXROUTER_BUG_MONITOR = previousMonitor
    await rm(root, { recursive: true, force: true })
  }
}

test("gemma quota turn-error names the gemma-quota gate and quota diagnosis", () => {
  const event = sanitizeTurnEvent({
    site: "gemma", step: "turn-error", outcome: "error",
    errorClass: "BROWSER_LOGIN_REQUIRED", quotaGate: "guest",
    guestQuotaGate: true, dispatched: false, modelId: MODEL_ID,
    diagnosis: "no-chat-request"
  })
  expect(event.detail).toMatchObject({
    gate: "gemma-quota", gateSignal: "quota-banner",
    gateOutcome: "blocked", diagnosis: "quota-login",
    quotaGate: "guest", guestQuotaGate: true
  })
  expect(event.retry.dispatched).toBe(false)
  // A signed-in limit is the same gate, never a guest claim.
  const limit = sanitizeTurnEvent({
    site: "gemma", step: "turn-error", outcome: "error",
    errorClass: "BROWSER_SITE_ERROR", quotaGate: "limit",
    dispatched: true, modelId: MODEL_ID
  })
  expect(limit.detail).toMatchObject({
    gate: "gemma-quota", gateOutcome: "blocked", quotaGate: "limit"
  })
  expect(limit.detail.guestQuotaGate).toBeUndefined()
  expect(limit.retry).toMatchObject({ dispatched: true, safety: "unsafe" })
  // Another site never gains Gemma's gate from a quota-shaped field.
  const other = sanitizeTurnEvent({
    site: "duckai", step: "turn-error", outcome: "error",
    errorClass: "BROWSER_LOGIN_REQUIRED", quotaGate: "guest",
    guestQuotaGate: true, modelId: MODEL_ID
  })
  expect(other.detail.gate).toBeUndefined()
  // A started particle never gains a blocked quota gate from a
  // stray quota-shaped field.
  const started = sanitizeTurnEvent({
    site: "gemma", step: "completion", outcome: "dispatched",
    quotaGate: "guest", guestQuotaGate: true, modelId: MODEL_ID
  })
  expect(started.detail.gate).toBeUndefined()
  // A success claim contradicted by its own quota-gate evidence is
  // not a success (cycle 75 H74-6): it files blocked with the
  // gemma-quota gate named, never succeeded/working.
  const contradicted = sanitizeTurnEvent({
    site: "gemma", step: "completion", outcome: "complete",
    quotaGate: "guest", guestQuotaGate: true, modelId: MODEL_ID
  })
  expect(contradicted.outcome).toBe("blocked")
  expect(contradicted.detail.gate).toBe("gemma-quota")
})

test("gemma model identity survives provider-prefixed ids, foreign prefix dropped", () => {
  for (const modelId of [MODEL_ID, `gemma/${MODEL_ID}`,
    `maxrouter-gemma/${MODEL_ID}`, `multiverse-gemma/${MODEL_ID}`]) {
    const event = sanitizeTurnEvent({
      site: "gemma", step: "dispatch", outcome: "dispatched",
      dispatchCount: 1, modelId
    })
    expect(event.model.id, modelId).toBe(MODEL_ID)
    expect(event.model.key).toBeTruthy()
  }
  const foreign = sanitizeTurnEvent({
    site: "gemma", step: "dispatch", outcome: "dispatched",
    modelId: `arena/${MODEL_ID}`
  })
  expect(foreign.model.id).toBeNull()
  expect(foreign.model.key).toBeNull()
})

test("turn recorder carries model label/auth/mode, not only the id hash", async () => {
  const seen = []
  const recorder = createTurnEventRecorder({
    site: "gemma",
    model: { id: `gemma/${MODEL_ID}`, label: "Gemma 4 26B",
      auth: "guest", mode: "Chat", modality: null, provider: null },
    sink: (event) => seen.push(event)
  })
  recorder.record("model-selected", { outcome: "ok" })
  recorder.record("completion", { outcome: "complete", dispatchCount: 1 })
  await recorder.flush()
  expect(seen).toHaveLength(2)
  for (const event of seen)
    expect(event.model).toMatchObject({
      id: MODEL_ID, label: "Gemma 4 26B", auth: "guest", mode: "Chat"
    })
})

function existingGemmaSender({ chatError = null } = {}) {
  const commands = []
  const sender = async (command) => {
    commands.push(command)
    if (command.type === "open-site")
      return { requestId: command.requestId, ok: true, siteId: "gemma",
        state: "ready", created: false, session: "browser-managed",
        guidance: "none" }
    if (command.type === "site-state")
      return { requestId: command.requestId, ok: true, siteId: "gemma",
        state: "ready", session: "browser-managed", guidance: "none" }
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true, dispatched: false,
        models: [{ label: "Gemma 4 26B", value: "Gemma 4 26B" }] }
    if (command.type === "chat-turn") {
      if (chatError) return { requestId: command.requestId, ok: false,
        siteId: "gemma", ...chatError }
      return { requestId: command.requestId, ok: true,
        text: "SECRET-ANSWER", dispatched: true }
    }
    throw new Error("unexpected command")
  }
  return { commands, sender }
}

async function existingGemmaLoader(sender) {
  const hooks = await GemmaPlugin({}, { existingBrowser: true,
    existingBrowserSender: sender })
  const flow = await hooks.auth.methods[0].authorize()
  const credential = await flow.callback()
  const auth = { type: "oauth", access: credential.access,
    refresh: credential.refresh }
  const models = await hooks.provider.models(null, { auth })
  const modelId = Object.values(models)[0].id
  const loader = await hooks.auth.loader(async () => auth)
  return { hooks, loader, modelId }
}

const chatFetch = (loader, modelId, prompt = "SECRET-PROMPT") =>
  loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: modelId,
      messages: [{ role: "user", content: prompt }] })
  })

test("existing-browser gemma chat records started+terminal monitor events", async () => {
  await withMonitorRoot(async (root) => {
    const { sender } = existingGemmaSender()
    const { hooks, loader, modelId } = await existingGemmaLoader(sender)
    try {
      const response = await chatFetch(loader, modelId)
      expect(response.status).toBe(200)
      await hooks.dispose()
      const { events } = await readBugEvents({ root, site: "gemma" })
      const chat = events.filter((event) => event.operation === "chat")
      expect(chat.map((event) => [event.stage, event.outcome])).toEqual([
        ["chat-turn", "started"], ["chat-complete", "succeeded"]
      ])
      expect(chat[0].detail.flowKey).toBeTruthy()
      expect(chat[1].detail.flowKey).toBe(chat[0].detail.flowKey)
      expect(chat[1].counts.dispatchCount).toBe(1)
      expect(chat[1].retry.dispatched).toBe(true)
      expect(chat[1].model.id).toBe(modelId)
      expect(chat[1].model.label).toBe("Gemma 4 26B")
      const text = JSON.stringify(events)
      expect(text).not.toContain("SECRET-PROMPT")
      expect(text).not.toContain("SECRET-ANSWER")
    } finally { await hooks.dispose().catch(() => {}) }
  })
})

test("existing-browser gemma chat failure records dispatch truth, no duplicate", async () => {
  await withMonitorRoot(async (root) => {
    const { commands, sender } = existingGemmaSender({
      chatError: { error: "BROWSER_LOGIN_REQUIRED", dispatched: false }
    })
    const { hooks, loader, modelId } = await existingGemmaLoader(sender)
    try {
      const response = await chatFetch(loader, modelId)
      expect(response.status).toBe(502)
      const body = await response.json()
      expect(body.error.code).toBe("BROWSER_LOGIN_REQUIRED")
      expect(body.error.dispatch_attempted).toBe(false)
      // Proven not-dispatched gate: wait in tab, resume exactly
      // once, second identical gate stop surfaces (never a loop).
      expect(commands.filter((c) => c.type === "chat-turn"))
        .toHaveLength(2)
      expect(commands.filter((c) => c.type === "site-state"))
        .toHaveLength(1)
      await hooks.dispose()
      const { events } = await readBugEvents({ root, site: "gemma" })
      const chat = events.filter((event) => event.operation === "chat")
      expect(chat.map((event) => [event.stage, event.outcome])).toEqual([
        ["chat-turn", "started"], ["chat-turn", "blocked"]
      ])
      expect(chat[1].error.code).toBe("BROWSER_LOGIN_REQUIRED")
      expect(chat[1].retry.dispatched).toBe(false)
      expect(chat[1].model.id).toBe(modelId)
      expect(JSON.stringify(events)).not.toContain("SECRET-PROMPT")
    } finally { await hooks.dispose().catch(() => {}) }
  })
})

test("provider gemma chat refusal before runtime is recorded once", async () => {
  await withMonitorRoot(async (root) => {
    const { sender } = existingGemmaSender()
    const hooks = await GemmaPlugin({}, { existingBrowser: true,
      existingBrowserSender: sender })
    try {
      // No credential: the provider refuses before any runtime chat.
      const loader = await hooks.auth.loader(async () => null)
      const response = await chatFetch(loader, MODEL_ID)
      expect(response.status).toBe(502)
      // Gemma is guest-mapped: no credential is not-connected,
      // never a login demand.
      expect((await response.json()).error.code)
        .toBe("EXISTING_BROWSER_NOT_CONNECTED")
      await hooks.dispose()
      const { events } = await readBugEvents({ root, site: "gemma" })
      const chat = events.filter((event) => event.operation === "chat")
      expect(chat).toHaveLength(1)
      expect(chat[0].outcome).toBe("blocked")
      expect(chat[0].error.code).toBe("EXISTING_BROWSER_NOT_CONNECTED")
      expect(chat[0].retry.dispatched).toBe(false)
      expect(chat[0].model.id).toBe(MODEL_ID)
      expect(JSON.stringify(events)).not.toContain("SECRET-PROMPT")
    } finally { await hooks.dispose().catch(() => {}) }
  })
})
