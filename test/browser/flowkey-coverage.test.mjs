import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, appendBugRecord, createTurnEventRecorder,
  readBugEvents, recordBugOperation, sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"

const FLOW = /^[0-9a-f]{16}$/
function expectOneFlow(events) {
  expect(events.length).toBeGreaterThan(0)
  for (const event of events) expect(event.detail.flowKey).toMatch(FLOW)
  expect(new Set(events.map((e) => e.detail.flowKey)).size).toBe(1)
  return events[0].detail.flowKey
}
function sinkRuntime(site) {
  const runtime = new BrowserRuntime(site)
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  return { runtime, events }
}

test("sink: orphan connect/discovery/chat particles each carry a flowKey", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-flowkey-"))
  try {
    // Stage-record route (CLI tab-focus, inspector, runtime recordBug).
    await appendBugRecord("arena",
      { step: "connect-confirm", outcome: "blocked", code: "BROWSER_ACCESS_DENIED" }, { root })
    await appendBugRecord("duckai",
      { step: "model-discovery", outcome: "failed", code: "BROWSER_NOT_READY" }, { root })
    // Direct event route (provider chat refusal, diagnostics terminal).
    await appendBugEvent({ site: "gemma", operation: "chat", stage: "chat-routing",
      outcome: "failed", error: new Error("BROWSER_MODEL_UNAVAILABLE") }, { root })
    const { events } = await readBugEvents({ root })
    expect(events).toHaveLength(3)
    for (const event of events) expect(event.detail.flowKey).toMatch(FLOW)
    // Distinct user actions never share a flow by accident.
    expect(new Set(events.map((e) => e.detail.flowKey)).size).toBe(3)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("nested operations and turn particles share the outer flowKey", async () => {
  const events = []
  const record = async (event) => { events.push(sanitizeBugEvent(event)) }
  await recordBugOperation(record,
    { site: "gemma", operation: "chat", stage: "chat-turn" },
    async () => {
      // Tool-loop wrapper nested inside the chat wrapper.
      await recordBugOperation(record,
        { site: "gemma", operation: "tool-loop", stage: "tool-turn" },
        async () => {
          const turn = createTurnEventRecorder({ site: "gemma",
            sink: (event) => events.push(event) })
          turn.record("model-selected", { outcome: "ok" })
          turn.record("completion", { outcome: "complete" })
          await turn.flush()
        })
      // Discovery nested inside the same user action.
      await recordBugOperation(record,
        { site: "gemma", operation: "discovery", stage: "catalogue" },
        async () => ({ models: 1 }))
    })
  expect(events.length).toBeGreaterThanOrEqual(8)
  expectOneFlow(events)
})

test("connect routes: google-unavailable, invalid mode, cookie-validate share one flow each", async () => {
  {
    const { runtime, events } = sinkRuntime("duckai")
    await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE")
    await runtime.flushBugRecords()
    expect(events.some((e) => e.stage === "google-path")).toBe(true)
    expectOneFlow(events)
    await runtime.dispose()
  }
  {
    const { runtime, events } = sinkRuntime("gemma")
    await expect(runtime.authorize("bogus-mode")).rejects.toThrow("INVALID_BROWSER_AUTH_MODE")
    await runtime.flushBugRecords()
    expect(events.some((e) => e.operation === "connect")).toBe(true)
    expectOneFlow(events)
    await runtime.dispose()
  }
  {
    const { runtime, events } = sinkRuntime("gemma")
    await expect(runtime.authorize("cookie-paste", "not a cookie paste at all ;;"))
      .rejects.toThrow()
    await runtime.flushBugRecords()
    expect(events.some((e) => e.stage === "cookie-validate")).toBe(true)
    expectOneFlow(events)
    await runtime.dispose()
  }
})

test("discovery routes: models and catalogueFor refusals carry a flowKey", async () => {
  const { runtime, events } = sinkRuntime("g4f")
  await expect(runtime.models("profile-1")).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "discovery")).toBe(true)
  expectOneFlow(events)
  events.length = 0
  await expect(runtime.catalogueFor("profile-1", "some-model"))
    .rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "discovery")).toBe(true)
  expectOneFlow(events)
  await runtime.dispose()
})

test("chat route: invalid turn started+terminal share one flowKey", async () => {
  const { runtime, events } = sinkRuntime("gemma")
  await expect(runtime.chatTurn("profile-1", { model: "x", messages: [] }))
    .rejects.toThrow()
  await runtime.flushBugRecords()
  expect(events.map((e) => e.outcome)).toEqual(["started", "failed"])
  expectOneFlow(events)
  await runtime.dispose()
})

test("existing-browser connect/discovery/chat particles share per-action flowKeys", async () => {
  const sender = async (command) => {
    if (command.type === "open-site")
      return { requestId: command.requestId, ok: true, siteId: "gemma",
        state: "ready", created: false, session: "browser-managed", guidance: "none" }
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true, dispatched: false,
        models: [{ label: "Gemma 4 26B", value: "Gemma 4 26B" }] }
    if (command.type === "chat-turn")
      return { requestId: command.requestId, ok: true, text: "OK", dispatched: true }
    throw new Error("unexpected command")
  }
  const runtime = new ExistingBrowserRuntime("gemma", {}, sender)
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }

  const flow = await runtime.authorize("browser")
  await flow.callback()
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "connect")).toBe(true)
  expect(events.some((e) => e.operation === "discovery")).toBe(true)
  const connectFlow = expectOneFlow(events)

  events.length = 0
  const models = await runtime.models(runtime.profileId, undefined, { forceRefresh: true })
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "discovery")).toBe(true)
  const discoveryFlow = expectOneFlow(events)
  expect(discoveryFlow).not.toBe(connectFlow)

  events.length = 0
  const modelId = [...models.keys()][0]
  await runtime.chatTurn(runtime.profileId,
    { model: modelId, messages: [{ role: "user", content: "hi" }] })
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "chat")).toBe(true)
  const chatFlow = expectOneFlow(events)
  expect(chatFlow).not.toBe(discoveryFlow)
  await runtime.dispose()
})

test("existing-browser connect refusal still records a flowKey particle", async () => {
  const runtime = new ExistingBrowserRuntime("gemma", {},
    async () => { throw new Error("unused") })
  const events = []
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  await expect(runtime.authorize("cookie-paste"))
    .rejects.toThrow("EXISTING_BROWSER_COOKIE_PASTE_NOT_USED")
  await runtime.flushBugRecords()
  expect(events.some((e) => e.operation === "connect")).toBe(true)
  expectOneFlow(events)
  await runtime.dispose()
})

test("deferred helper validate/import callbacks re-enter the connect flow", async () => {
  const { confirmationPage } = await import("../../src/browser/confirmation.mjs")
  const { currentBugFlowKey, newBugFlowKey, withBugFlow } =
    await import("../../src/browser/bug-monitor.mjs")
  const flowKey = newBugFlowKey()
  const seen = []
  const helper = await withBugFlow(flowKey, () => confirmationPage({
    label: "Gemma AI", pasteCookies: true,
    importCookies: async () => { seen.push(currentBugFlowKey()) },
    validate: async () => { seen.push(currentBugFlowKey()); return 1 }
  }))
  const origin = new URL(helper.url).origin
  try {
    const imported = await fetch(`${helper.url}/cookies`, { method: "POST",
      headers: { origin }, body: new URLSearchParams({ cookies: "a=b" }) })
    expect(imported.status).toBe(200)
    const confirmed = await fetch(helper.url,
      { method: "POST", headers: { origin } })
    expect(confirmed.status).toBe(200)
    await helper.completion
    expect(seen).toEqual([flowKey, flowKey])
  } finally { helper.cancel() }
})
