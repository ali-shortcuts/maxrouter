import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import { readBridgeBody } from "../../src/browser/request-body.mjs"
import { validateLocatorProposal } from "../../src/browser/hardening.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { validateOptions } from "../../src/browser/options.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"
import { messageKeyOf, accountBudget } from "../../src/browser/compaction.mjs"
import { transcriptOf } from "../../src/browser/ui.mjs"
import {
  createAgentGuardState, observeToolCall, observeToolResult
} from "../../src/browser/agent-guards.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { reconcileAfterStall } from "../../src/browser/stall.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ExistingBrowserRuntime, EXISTING_BROWSER_PROFILE_ID,
  NativeMessageDecoder, encodeNativeMessage
} from "../../src/browser/existing-browser.mjs"
import {
  createAccountRegistry, addAccount, parseAccountRegistry
} from "../../src/browser/accounts.mjs"

// Third bug-hunt lane C (code fragile-algorithm adversarial), base
// 5dcaff9. Fixture-only: no live site, browser, or account claim.

test("bridge body rejects invalid UTF-8 and lone surrogates instead of altering the prompt", async () => {
  const head = new TextEncoder().encode(
    '{"messages":[{"role":"user","content":"hi ')
  const tail = new TextEncoder().encode('"}]}')
  const bad = new Uint8Array([...head, 0xff, 0xfe, ...tail])
  await expect(readBridgeBody(null, bad)).rejects.toThrow("INVALID_MESSAGES")
  const request = new Request("http://local.invalid/", {
    method: "POST", body: bad })
  await expect(readBridgeBody(request)).rejects.toThrow("INVALID_MESSAGES")
  // A literal lone surrogate in a string body hashes/renders as the
  // replacement character downstream: two different prompts would
  // share one conversation identity. Refuse, never alter.
  await expect(readBridgeBody(null, '{"a":"\ud800"}'))
    .rejects.toThrow("INVALID_MESSAGES")
  await expect(readBridgeBody(null, '{"a":"\ud801"}'))
    .rejects.toThrow("INVALID_MESSAGES")
  expect(await readBridgeBody(null, '{"a":"ok"}')).toBe('{"a":"ok"}')
})

test("transcript and accounting refuse lone surrogates in message text", () => {
  const messages = [{ role: "user", content: "hi \ud800" }]
  expect(() => transcriptOf(messages)).toThrow()
  expect(() => accountBudget(messages)).toThrow()
})

test("locator gate rejects chained engines, namespaces and hashed attribute/id selectors", () => {
  const bad = [
    "div >> text=Save",
    "button >> internal:text=Save",
    "div >> xpath=//button",
    "div >> css=button",
    "*|button",
    "svg|a",
    "[class*='aBc12345Xy']",
    "[class~='aBc12345Xy']",
    "#aBc12345Xy",
    "button >> nth = 0"
  ]
  for (const selector of bad) {
    const verdict = validateLocatorProposal(
      { send: selector }, { uniqueSlots: ["send"] })
    expect(verdict.ok, selector).toBe(false)
  }
  // A comma inside a quoted attribute value is one identity, not a
  // union: the unique-slot union check must not false-reject it.
  expect(validateLocatorProposal(
    { send: "[aria-label='Save, continue']" },
    { uniqueSlots: ["send"] }).ok).toBe(true)
  expect(validateLocatorProposal(
    { send: "button[aria-label='Send']" },
    { uniqueSlots: ["send"] }).ok).toBe(true)
})

test("cookie import refuses partitioned first-party rows and codes Google ccTLDs precisely", () => {
  const site = { id: "duckai", url: "https://duck.ai/", anonymous: true }
  // Host-only and domain scope rows are distinct jar entries and
  // both preserve exactly (pinned by cookies.test.mjs); a
  // first-party-partitioned row is not.
  // Firefox Total Cookie Protection rows carry firstPartyDomain:
  // a partitioned cookie must never import as an unpartitioned one.
  expect(() => parseSiteCookies(JSON.stringify([
    { name: "s", value: "aaa", domain: "duck.ai",
      firstPartyDomain: "evil.example" }
  ]), site)).toThrow(/COOKIE_IMPORT_/)
  // Google ccTLD exports keep the precise Google code.
  try {
    parseSiteCookies(JSON.stringify([
      { name: "s", value: "aaa", domain: ".google.co.uk" }]), site)
    throw new Error("accepted")
  } catch (error) {
    expect(error.message).toBe("COOKIE_IMPORT_GOOGLE_NOT_ALLOWED")
  }
})

test("validateOptions refuses relative or control-character executablePath", () => {
  for (const executablePath of ["chrome", "./chrome", "bin/chrome",
    "/tmp/chrome\nrm", "/tmp/\0chrome", "/tmp/chrome\r"]) {
    expect(() => validateOptions({ executablePath }),
      JSON.stringify(executablePath)).toThrow(/INVALID_BROWSER_EXECUTABLE/)
  }
  expect(() => validateOptions({ executablePath: "/usr/bin/google-chrome" }))
    .not.toThrow()
})

test("tool-result error state is part of message identity in both key implementations", () => {
  const base = { role: "tool", tool_call_id: "call-1", name: "read_file",
    content: "same text" }
  const success = messageKeys([base])[0]
  for (const failed of [
    { ...base, is_error: true },
    { ...base, isError: true },
    { ...base, status: "error" }
  ]) {
    expect(messageKeys([failed])[0]).not.toBe(success)
    expect(messageKeyOf(failed)).toBe(messageKeys([failed])[0])
  }
  expect(messageKeyOf(base)).toBe(success)
  // Guard loop detection accepts every error spelling the delivery
  // framing accepts, or a status:"error" host bypasses the streak.
  let state = createAgentGuardState({ repeatThreshold: 2 })
  for (let round = 0; round < 2; round++) {
    const call = observeToolCall(state,
      { name: "read_file", arguments: { path: "x" } })
    state = call.state
    const result = observeToolResult(state,
      { content: "boom", status: "error" })
    state = result.state
    if (round === 1) {
      expect(result.decision.action).toBe("warn")
      expect(result.decision.reason).toBe("repeated-identical-error")
    }
  }
})

test("reconciled repeated answer keeps its positional tail slot", async () => {
  // A landed answer identical to the previous one is still a new
  // suffix entry: deduplicating by value misaligns the offset
  // proof for every later turn. A short tail itself is legitimate
  // (pre-existing answers are count-proven).
  const root = await mkdtemp(join(tmpdir(), "maxrouter-third-"))
  const store = new CheckpointStore({ root })
  const profileId = "11111111-2222-4333-8444-555555555555"
  const checkpoint = await store.create({
    siteId: "duckai", profileId, conversationKey: "session-1",
    agent: "coding-agent", modelId: "ui-abc123",
    phase: "awaiting-tool-result",
    messageKeys: messageKeys([{ role: "user", content: "again" }]),
    pendingToolCall: { id: "call-1", name: "edit_file", argumentsText: "{}" },
    answerHashes: [digest("same answer")], answerCount: 1
  })
  await store.transition("duckai", checkpoint.checkpointId, "dispatch-pending")
  await store.transition("duckai", checkpoint.checkpointId, "dispatched-uncertain")
  const current = await store.load("duckai", checkpoint.checkpointId)
  const reconciled = await reconcileAfterStall({
    store, checkpoint: current, expectedAnswers: 1,
    inspect: async () => ({ answers: 2, lastAnswer: "same answer",
      busy: false, challenge: false, errors: 0, composerValue: "" })
  })
  expect(reconciled.outcome).toBe("landed")
  expect(reconciled.checkpoint.history.answerCount).toBe(2)
  expect(reconciled.checkpoint.history.answerHashes)
    .toEqual([digest("same answer"), digest("same answer")])
})

test("compaction accounting measures tool bounds in UTF-8 bytes like the transcript", () => {
  // 60k two-byte letters: under the 96k char count, over the 96k
  // byte bound transcriptOf enforces. Accounting must not bless it.
  const toolText = "\u0645".repeat(60_000)
  const messages = [
    { role: "user", content: "go" },
    { role: "assistant", content: null, tool_calls: [{
      id: "call-1", type: "function",
      function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call-1", name: "read_file",
      content: toolText },
    { role: "user", content: "next" }
  ]
  const accounting = accountBudget(messages)
  expect(accounting.withinBounds).toBe(false)
  expect(accounting.violations.some(
    (violation) => violation.bound === "tool-result-chars")).toBe(true)
  // Tool-call arguments: 70k two-byte letters inside a JSON string
  // exceed the 128k byte bound even under the char count.
  const bigArgs = JSON.stringify({ path: "\u0645".repeat(70_000) })
  expect(() => accountBudget([
    { role: "user", content: "go" },
    { role: "assistant", content: null, tool_calls: [{
      id: "call-1", type: "function",
      function: { name: "read_file", arguments: bigArgs } }] }
  ])).toThrow()
})

test("native message codec fails coded on malformed frames", () => {
  const decoder = new NativeMessageDecoder()
  const frame = Buffer.alloc(4)
  frame.writeUInt32LE(0)
  expect(() => decoder.push(frame))
    .toThrow(/EXISTING_BROWSER_(RESPONSE_INVALID|MESSAGE_TOO_LARGE)/)
  const decoder2 = new NativeMessageDecoder()
  const junk = Buffer.from("not json", "utf8")
  const header = Buffer.alloc(4)
  header.writeUInt32LE(junk.length)
  expect(() => decoder2.push(Buffer.concat([header, junk])))
    .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
  expect(() => encodeNativeMessage(undefined))
    .toThrow(/EXISTING_BROWSER_/)
  const circular = {}
  circular.self = circular
  expect(() => encodeNativeMessage(circular))
    .toThrow(/EXISTING_BROWSER_/)
})

function existingRuntime() {
  const commands = []
  const sender = async (command) => {
    commands.push(command)
    if (command.type === "discover-models")
      return { requestId: command.requestId, ok: true, siteId: "duckai",
        models: [{ label: "Model X", value: "model-x" }] }
    return { requestId: command.requestId, ok: true, siteId: "duckai",
      text: `answer-${commands.filter((c) => c.type === "chat-turn").length}`,
      dispatched: true }
  }
  const runtime = new ExistingBrowserRuntime("duckai", {}, sender)
  runtime.bugMonitor = () => {}
  return { runtime, commands,
    chats: () => commands.filter((c) => c.type === "chat-turn") }
}

test("existing-browser seeds system/history, continues exactly, caches exact retry", async () => {
  const { runtime, chats } = existingRuntime()
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const scope = { conversationId: "conv-history" }
  const first = [
    { role: "system", content: "Be terse." },
    { role: "user", content: "first question" }
  ]
  const one = await runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: first }, undefined, scope)
  // The system prompt must reach the tab, not be silently dropped.
  expect(chats()[0].prompt).toContain("Be terse.")
  expect(chats()[0].prompt).toContain("first question")
  // Exact retry of a completed turn is cached, never redispatched.
  const retry = await runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: first }, undefined, scope)
  expect(retry.text).toBe(one.text)
  expect(chats()).toHaveLength(1)
  // Exact continuation sends only the new turn.
  const second = await runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: [
      ...first,
      { role: "assistant", content: one.text },
      { role: "user", content: "second question" }
    ] }, undefined, scope)
  expect(second.text).toBe("answer-2")
  expect(chats()[1].prompt).toBe("second question")
  // A divergent history (edited system) must not silently continue
  // in the tab thread built from different context.
  await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: [
      { role: "system", content: "Be verbose." },
      { role: "user", content: "first question" },
      { role: "assistant", content: one.text },
      { role: "user", content: "third question" }
    ] }, undefined, scope)).rejects.toThrow(/BROWSER_CONVERSATION_CONFLICT/)
  expect(chats()).toHaveLength(2)
  await runtime.dispose()
})

test("existing-browser refuses tool-role and malformed history instead of dropping it", async () => {
  const { runtime, chats } = existingRuntime()
  await runtime.models(EXISTING_BROWSER_PROFILE_ID)
  const scope = { conversationId: "conv-shape" }
  await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: [
      { role: "tool", tool_call_id: "c1", content: "result" },
      { role: "user", content: "hi" }
    ] }, undefined, scope)).rejects.toThrow()
  await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
    { model: "Model X", messages: [
      { role: "user", content: [{ type: "image", text: "hi" }] }
    ] }, undefined, scope)).rejects.toThrow(/BROWSER_TEXT_ONLY/)
  expect(chats()).toHaveLength(0)
  await runtime.dispose()
})

test("account labels fold confusables and ids never collide with profile ids", () => {
  let registry = createAccountRegistry()
  registry = addAccount(registry, "duckai", { label: "Work" }).registry
  // Fullwidth W and Cyrillic o render as the same label: selecting
  // between them is account confusion, so the second is refused.
  expect(() => addAccount(registry, "duckai", { label: "\uff37ork" }))
    .toThrow(/ACCOUNT_LABEL_IN_USE/)
  expect(() => addAccount(registry, "duckai", { label: "W\u043erk" }))
    .toThrow(/ACCOUNT_LABEL_IN_USE/)
  const account = registry.sites.duckai.accounts[0]
  const forged = structuredClone(registry)
  forged.sites.gemma = {
    activeAccountId: account.profileId,
    accounts: [{
      id: account.profileId, slot: 1, label: "Other", enabled: true,
      profileId: "123e4567-e89b-42d3-a456-426614174000",
      origin: "created", createdAt: 1, updatedAt: 1
    }]
  }
  expect(() => parseAccountRegistry(forged))
    .toThrow(/ACCOUNT_INVALID_REGISTRY/)
})

test("extension never silently truncates model identity or answers", async () => {
  const contentJs = await readFile(
    new URL("../../extension/content.js", import.meta.url), "utf8")
  // Source pins for the two silent-truncation sites: an over-bound
  // answer/model must fail precise, not slice to the bound.
  expect(contentJs).not.toContain("candidate.text.slice(0, MAX_TEXT_CHARS)")
  expect(contentJs).not.toContain("models.slice(0, MAX_MODELS)")
  expect(contentJs).not.toContain(".slice(0, 200)")
  // Background: a discovered label over the bound is an invalid
  // response, never a truncated identity two models can share.
  const backgroundJs = await readFile(
    new URL("../../extension/background.js", import.meta.url), "utf8")
  const replies = []
  let handler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { handler = fn } },
    postMessage(value) { replies.push(value) }
  }
  const tab = { id: 1, windowId: 1, url: "https://duck.ai/",
    status: "complete", active: true, lastAccessed: 1 }
  const chrome = {
    runtime: { connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} } },
    tabs: {
      query: async () => [tab],
      create: async () => tab,
      update: async () => {},
      get: async () => tab,
      sendMessage: async (_id, message) => message.type === "maxrouter-state"
        ? { state: "ready" }
        : { ok: true, models: [
            { label: "M".repeat(201), value: "m1" },
            { label: "M".repeat(200) + "x", value: "m2" }] }
    },
    windows: { getLastFocused: async () => ({ id: 1 }),
      update: async () => {} }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  handler({ type: "discover-models", requestId: "req-trunc-1",
    siteId: "duckai", timeoutMs: 5000 })
  const deadline = Date.now() + 5000
  while (!replies.length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20))
  expect(replies[0]?.ok).toBe(false)
})
