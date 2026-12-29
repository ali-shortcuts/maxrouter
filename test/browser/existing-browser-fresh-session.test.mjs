// Lane 3 regressions (owner live export 2026-12-25): Duck.ai chat
// burst of 14 BROWSER_CONVERSATION_CONFLICT + 2 chat-cached, zero
// dispatched, while discovery worked. Root cause: the
// existing-browser runtime never inherited the isolated runtime's
// fresh-start semantics. Magpie's Test-models probes arrive with an
// empty sessionID (unscoped), so every model collapsed onto the one
// default conversation: the established model served a cached reply
// and every other model conflicted on the identical history. A fresh
// Magpie session likewise conflicted with the stale tab lock instead
// of rolling the one tab over to a fresh thread.
// Fixture evidence only: no real site, sign-in, or live claim.
import { test, expect } from "bun:test"
import {
  EXISTING_BROWSER_PROFILE_ID, ExistingBrowserRuntime,
  validateExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"
import { responseFor } from "../../src/browser/provider.mjs"
import { sanitizeBugEvent, siteVerdictOf }
  from "../../src/browser/bug-monitor.mjs"

const profile = EXISTING_BROWSER_PROFILE_ID
const MODELS = Array.from({ length: 16 }, (_, i) => ({
  label: `Model ${i}`, value: `model-${i}` }))

function fixture({ delayMs = 0, failChat = null } = {}) {
  const chats = []
  const events = []
  let inFlight = 0, maxInFlight = 0
  const sender = async (command) => {
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true,
        dispatched: false, models: MODELS }
    if (command.type === "chat-turn") {
      chats.push(command)
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        if (delayMs)
          await new Promise((resolve) => setTimeout(resolve, delayMs))
        if (failChat) throw failChat(command)
        return { requestId: command.requestId, ok: true,
          text: `answer from ${command.model.value}`,
          dispatched: true }
      } finally { inFlight-- }
    }
    throw new Error(`unexpected ${command.type}`)
  }
  const rt = new ExistingBrowserRuntime("duckai", {}, sender)
  rt.bugMonitor = (event) => events.push(event)
  return { rt, chats, events, maxInFlight: () => maxInFlight }
}
const probe = (model) => ({ model, max_tokens: 16,
  messages: [{ role: "user", content: "hi" }] })

test("Test-models batch: unscoped probes dispatch live per model, serialized, never cached/conflict", async () => {
  const { rt, chats, maxInFlight } = fixture({ delayMs: 2 })
  // Earlier live turn establishes the tab thread (empty sessionID).
  const first = await rt.chatTurn(profile, probe("model-0"))
  expect(first.cached).toBe(false)
  expect(first.dispatchCount).toBe(1)
  // Magpie Test models: same tiny probe, every model, concurrent,
  // no session identity.
  const results = await Promise.all(
    MODELS.map((model) => rt.chatTurn(profile, probe(model.value))))
  expect(results.map((r) => r.text))
    .toEqual(MODELS.map((m) => `answer from ${m.value}`))
  // A probe answer is live evidence only when dispatched: the
  // established model must not serve its cached reply as a test pass.
  expect(results.every((r) => r.cached === false
    && r.dispatchCount === 1)).toBe(true)
  expect(chats).toHaveLength(1 + MODELS.length)
  // Every probe starts a fresh thread in the one tab instead of
  // mixing into (or conflicting with) the previous probe's thread.
  expect(chats.every((c) => c.freshConversation === true)).toBe(true)
  // Concurrent same-site turns serialize on the one tab.
  expect(maxInFlight()).toBe(1)
  await rt.dispose()
})

test("fresh Magpie session rolls the tab over instead of conflicting with the stale lock", async () => {
  const { rt, chats } = fixture()
  await rt.chatTurn(profile, probe("model-0"), undefined,
    { key: "session-old", agent: "" })
  const fresh = await rt.chatTurn(profile,
    { model: "model-1",
      messages: [{ role: "user", content: "new topic" }] },
    undefined, { key: "session-fresh", agent: "" })
  expect(fresh.text).toBe("answer from model-1")
  expect(fresh.conversationId).toBe("session-fresh")
  expect(chats.at(-1).freshConversation).toBe(true)
  // Exact continuation of the fresh session stays in its thread:
  // only the new turn is sent, no fresh-thread rollover.
  const follow = await rt.chatTurn(profile,
    { model: "model-1", messages: [
      { role: "user", content: "new topic" },
      { role: "assistant", content: "answer from model-1" },
      { role: "user", content: "and then" }] },
    undefined, { key: "session-fresh", agent: "" })
  expect(follow.cached).toBe(false)
  expect(chats.at(-1).prompt).toBe("and then")
  expect(chats.at(-1).freshConversation).toBeUndefined()
  await rt.dispose()
})

test("concurrent fresh sessions queue and serialize instead of conflicting", async () => {
  const { rt, chats, maxInFlight } = fixture({ delayMs: 5 })
  const [a, b] = await Promise.all([
    rt.chatTurn(profile, probe("model-0"), undefined,
      { key: "session-a", agent: "" }),
    rt.chatTurn(profile, probe("model-1"), undefined,
      { key: "session-b", agent: "" })
  ])
  expect(a.text).toBe("answer from model-0")
  expect(b.text).toBe("answer from model-1")
  expect(chats.map((c) => c.model.value))
    .toEqual(["model-0", "model-1"])
  expect(maxInFlight()).toBe(1)
  await rt.dispose()
})

test("scoped exact retry is cached and labelled; unscoped identical probe dispatches live", async () => {
  const { rt, chats, events } = fixture()
  await rt.chatTurn(profile, probe("model-0"), undefined,
    { key: "session-a", agent: "" })
  const retry = await rt.chatTurn(profile, probe("model-0"),
    undefined, { key: "session-a", agent: "" })
  expect(retry).toMatchObject({ text: "answer from model-0",
    cached: true, dispatchCount: 0 })
  expect(chats).toHaveLength(1)
  const cachedEvent = events.filter((e) => e.stage === "chat-cached")
  expect(cachedEvent).toHaveLength(1)
  expect(cachedEvent[0].retry.dispatched).toBe(false)
  // The same probe with no session identity is a new test, not a
  // retry: it must dispatch live in a fresh thread.
  const unscoped = await rt.chatTurn(profile, probe("model-0"))
  expect(unscoped).toMatchObject({ cached: false, dispatchCount: 1 })
  expect(chats).toHaveLength(2)
  expect(chats.at(-1).freshConversation).toBe(true)
  await rt.dispose()
})

test("uncertain turn is never resent across model/session rollover", async () => {
  const uncertain = () => {
    const error = new Error("BROWSER_TURN_UNCERTAIN")
    error.dispatchAttempted = true
    error.automaticRetry = false
    return error
  }
  const { rt, chats } = fixture({ failChat: uncertain })
  await expect(rt.chatTurn(profile, probe("model-0"), undefined,
    { key: "session-a", agent: "" }))
    .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect(chats).toHaveLength(1)
  // Same probe, different model, fresh session: still the uncertain
  // turn. Rollover must not become a resend path.
  await expect(rt.chatTurn(profile, probe("model-1"), undefined,
    { key: "session-b", agent: "" }))
    .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  await expect(rt.chatTurn(profile, probe("model-1")))
    .rejects.toThrow("BROWSER_TURN_UNCERTAIN")
  expect(chats).toHaveLength(1)
  await rt.dispose()
})

test("divergent history under the same session still conflicts, nothing dispatched", async () => {
  const { rt, chats } = fixture()
  await rt.chatTurn(profile, probe("model-0"), undefined,
    { key: "session-a", agent: "" })
  await expect(rt.chatTurn(profile,
    { model: "model-0", messages: [
      { role: "user", content: "different" },
      { role: "assistant", content: "invented" },
      { role: "user", content: "continue" }] },
    undefined, { key: "session-a", agent: "" }))
    .rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(chats).toHaveLength(1)
  await rt.dispose()
})

test("chat-turn command freshConversation is a closed boolean", () => {
  const base = { type: "chat-turn", requestId: "request-1",
    siteId: "duckai", model: { label: "Model 0", value: "model-0" },
    prompt: "hi", timeoutMs: 30000 }
  expect(validateExistingBrowserCommand(
    { ...base, freshConversation: true }).freshConversation).toBe(true)
  expect(validateExistingBrowserCommand(base).freshConversation)
    .toBeUndefined()
  expect(() => validateExistingBrowserCommand(
    { ...base, freshConversation: "yes" })).toThrow()
  expect(() => validateExistingBrowserCommand(
    { ...base, freshConversation: true, url: "https://evil.example" }))
    .toThrow()
})

test("cached reply is labelled in the host response, never a live dispatch", async () => {
  const cached = responseFor("answer", "duckai/ui-x", false, "conv-1",
    null, { cached: true, dispatchCount: 0 })
  expect(cached.headers.get("x-maxrouter-cached")).toBe("true")
  expect(cached.headers.get("x-maxrouter-dispatch-count")).toBe("0")
  const body = await cached.json()
  expect(body.cached).toBe(true)
  expect(body.dispatch_count).toBe(0)
  const live = responseFor("answer", "duckai/ui-x", false, "conv-1",
    null, { cached: false, dispatchCount: 1 })
  expect(live.headers.get("x-maxrouter-cached")).toBe("false")
  const liveBody = await live.json()
  expect(liveBody.cached).toBe(false)
  expect(liveBody.dispatch_count).toBe(1)
})

test("monitor verdict: a cached success never proves the site works or resolves a failure", () => {
  const particle = (input) => sanitizeBugEvent({
    timestamp: "2026-12-25T14:11:36.000Z", ...input })
  const events = [
    particle({ site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: { code: "BROWSER_CONVERSATION_CONFLICT" },
      retry: { dispatched: false } }),
    particle({ site: "duckai", operation: "chat", stage: "chat-cached",
      outcome: "succeeded", retry: { dispatched: false } })
  ]
  const verdict = siteVerdictOf(events, "duckai")
  expect(verdict.state).not.toBe("working")
  expect(verdict.workedBefore).toBe(false)
  expect(verdict.failureStreak).toBe(1)
  expect(verdict.cachedSuccesses).toBe(1)
  // A live chat success still resolves it.
  const resolved = siteVerdictOf([...events,
    particle({ site: "duckai", operation: "chat",
      stage: "chat-complete", outcome: "succeeded",
      retry: { dispatched: true } })], "duckai")
  expect(resolved.state).toBe("working")
  expect(resolved.cachedSuccesses).toBe(1)
})

test("every conflict names its exact element as innerStage, threaded to monitor and popup export", async () => {
  const { projectPopupExport } = await import(
    "../../src/browser/extension-popup.mjs")
  const { conversationConflict, CONFLICT_INNER_STAGES } = await import(
    "../../src/browser/hardening.mjs")
  // Helper: closed enum only, unknown shapes still name a stage.
  expect(conversationConflict("conflict-model-mismatch").innerStage)
    .toBe("conflict-model-mismatch")
  expect(conversationConflict("page text here").innerStage)
    .toBe("conflict-unspecified")
  expect(CONFLICT_INNER_STAGES.length).toBeGreaterThan(10)
  const { rt, events } = fixture()
  await rt.chatTurn(profile, probe("model-0"), undefined,
    { key: "session-a", agent: "" })
  const error = await rt.chatTurn(profile,
    { model: "model-0", messages: [
      { role: "user", content: "different" },
      { role: "assistant", content: "invented" },
      { role: "user", content: "continue" }] },
    undefined, { key: "session-a", agent: "" })
    .then(() => null, (e) => e)
  expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
  expect(error.innerStage).toBe("conflict-history-mismatch")
  // Monitor particle carries it through sanitization (never "-").
  const terminal = events.filter((e) => e.outcome === "failed").at(-1)
  expect(terminal.error.innerStage).toBe("conflict-history-mismatch")
  const sanitized = sanitizeBugEvent({
    timestamp: "2026-12-25T14:11:36.000Z", site: "duckai",
    operation: "chat", stage: "chat-turn", outcome: "failed",
    error, retry: { dispatched: false } })
  expect(sanitized.detail.innerStage).toBe("conflict-history-mismatch")
  const verdict = siteVerdictOf([sanitized], "duckai")
  expect(verdict.lastFailure.innerStage)
    .toBe("conflict-history-mismatch")
  // Popup export (the owner's bug report surface) keeps it as
  // errorStage instead of dropping it to null.
  const exported = projectPopupExport({
    summary: {}, events: [sanitized] })
  expect(exported.events.at(-1).errorStage)
    .toBe("conflict-history-mismatch")
  expect(exported.monitor.lastError.errorStage)
    .toBe("conflict-history-mismatch")
  await rt.dispose()
})
