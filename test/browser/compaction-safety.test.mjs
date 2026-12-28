// WAVE6-3 / R7 compaction safety. Synthetic pages only; no website
// traffic. Through the public BrowserRuntime.chatTurn entry point:
// - summary/plan validation happens BEFORE any stale retire or
//   eviction: a bad summary never destroys the old conversation;
// - an explicit summary within bounds is never silently ignored:
//   it either rolls over (forced plan) or refuses precise;
// - rollover key space is one canonical (effective) space, with the
//   original host history aliased onto it so exact retries,
//   continuations and uncertain reconciliation in the history the
//   host actually presents keep working.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { digest, messageKeys } from "../../src/browser/conversations.mjs"
import { TOOL_CALL_OPEN, TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"

const TOOLS = [{ type: "function", function: { name: "read_file", parameters: {
  type: "object", properties: { path: { type: "string" } }, required: ["path"] } } }]
const envelope = (args) =>
  `${TOOL_CALL_OPEN}\n${JSON.stringify({ name: "read_file", arguments: args })}\n${TOOL_CALL_CLOSE}`

const AGENT = digest("parent-agent")
const identity = createModelIdentity({ site: "gemma", value: "model-x", name: "Model X" })
const MODEL = identity.id
const row = () => ({
  id: MODEL, name: "Model X", fullName: "Model X", value: "model-x",
  kind: "named", orchestratorChosen: false, selected: true,
  scope: { site: "gemma", mode: null, modality: null, provider: null }
})
const catalogue = (...rows) => {
  const models = new Map(rows.map((r) => [r.id, r]))
  Object.defineProperty(models, "catalogue", { value: Object.freeze({
    complete: true, status: "complete", counts: {}, filterPresent: false,
    checkedValue: rows[0]?.value ?? null,
    scope: { site: "gemma", mode: null, modality: null, provider: null }
  }) })
  return models
}

function fakePage(state) {
  const node = () => ({
    isContentEditable: false,
    get value() { return state.composerValue }, set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue }, set innerText(v) { state.composerValue = v },
    matches: () => false, getAttribute: () => null, closest: () => null,
    dispatchEvent: () => true,
    getBoundingClientRect: () => ({ width: 400, height: 40, left: 0, top: 0, right: 400, bottom: 40 })
  })
  const locator = (selector) => {
    const self = {
      filter: () => self, first: () => self,
      nth: (i) => ({ ...locator(selector), innerText: async () => state.answers[i] ?? "" }),
      count: async () => selector.includes("chat-markdown") ? state.answers.length
        : selector.includes("menuitem") ? 0 : 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {
        state.clicks.push(selector)
        if (selector.includes("Start a new chat")) { state.answers = []; state.composerValue = "" }
      },
      waitFor: async () => {}, focus: async () => {},
      fill: async (text) => { state.composerValue = text },
      getAttribute: async () => null,
      innerText: async () => selector.includes("aria-haspopup") ? "Model X" : "",
      evaluate: async (fn, arg) => fn(node(), arg),
      evaluateAll: async (fn, arg) => selector.includes("chat-markdown")
        ? fn(state.answers.map((text) => ({ innerText: text })), arg)
        : fn([], arg),
      locator: () => locator("nested")
    }
    return self
  }
  const page = {
    state,
    url: () => state.url, isClosed: () => state.closed,
    bringToFront: async () => {},
    close: async () => { state.closed = true },
    goto: async (url) => { state.navigations.push(url); state.url = url; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    context: () => state.context,
    // Model the dispatched user bubble: prompt-echo counts are
    // the binding proof reconciliation requires (H56-4) when no
    // prior answer history exists on the rollover tab.
    evaluate: async (_fn, arg) => typeof arg === "string" && arg.includes("recaptcha") ? false
      : arg && typeof arg === "object" && arg.maxrouterPromptEcho
        ? { exact: state.userTurns.filter((text) =>
            text.replace(/\s+/g, " ").trim()
              === String(arg.prompt).replace(/\s+/g, " ").trim()).length,
            body: 0 }
        : null,
    locator
  }
  state.page = page
  return page
}
const pageState = (context) => ({
  url: "https://gemmaai.online/chat", answers: [], userTurns: [],
  composerValue: "",
  closed: false, clicks: [], navigations: [], context
})

async function fixture(options = {}) {
  const profile = randomUUID()
  const root = await mkdtemp(join(tmpdir(), "multiverse-compaction-safety-"))
  const runtime = new BrowserRuntime("gemma", { captchaWaitMs: 5_000, ...options })
  runtime.checkpointStore = new CheckpointStore({ root })
  runtime.stallSleep = async () => {}
  const pages = []
  const context = {
    pages: () => pages.filter((p) => !p.isClosed()),
    newPage: async () => { const p = fakePage(pageState(context)); pages.push(p); return p },
    close: async () => {}
  }
  const anchor = fakePage(pageState(context)); pages.push(anchor)
  runtime.contexts.set(profile, context)
  runtime.connectedPages.set(profile, anchor)
  runtime.cacheCatalogue(profile, catalogue(row()))
  const sends = []
  let script = async () => "answer"
  runtime.sendTurn = async (page, sendOptions) => {
    await sendOptions.beforeSubmit?.()
    sends.push({ page, prompt: sendOptions.prompt })
    page.state.userTurns.push(sendOptions.prompt)
    sendOptions.onSubmit?.()
    page.state.composerValue = ""
    const text = await script(sends.length, sendOptions, page)
    if (typeof text === "string") page.state.answers.push(text)
    return text
  }
  const turn = (messages, extra = {}, scope = { key: "session-1", agent: AGENT }) =>
    runtime.chatTurn(profile, { model: MODEL, messages, ...extra }, undefined, scope)
  const pool = () => runtime.pool(profile)
  const entries = () => [...pool().entries.values()]
  return { runtime, profile, anchor, pages, sends, turn, pool, entries,
    scriptSend: (fn) => { script = fn } }
}

// Over-bounds history with no assistant turn: the fresh-start shape
// whose claim would stale-retire a same-key completed entry.
const overBoundsFresh = () => [
  { role: "system", content: "be precise" },
  ...Array.from({ length: 40 }, (_, i) => ({
    role: "user", content: `question ${i} ` + "q".repeat(9_000)
  }))
]
// Over-bounds host history with assistant turns (the rollover seed).
const overBoundsHistory = () => [
  { role: "system", content: "be precise" },
  ...Array.from({ length: 30 }, (_, i) => [
    { role: "user", content: `question ${i} ` + "q".repeat(9_000) },
    { role: "assistant", content: `answer ${i} ` + "a".repeat(9_000) }
  ]).flat(),
  { role: "user", content: "continue the task" }
]
const SUMMARY = "Goal: finish. Progress: many steps done. Next: continue."

test("R7 bad summary / bad plan / no summary never retire the stale same-key conversation", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => "old answer")
    await f.turn([{ role: "user", content: "old task" }])
    const oldEntry = f.entries()[0]
    const oldPage = oldEntry.page
    expect(oldPage.isClosed()).toBe(false)
    expect(f.sends).toHaveLength(1)

    // Oversized summary: plan validation must precede stale retire.
    await expect(f.turn(overBoundsFresh(), {
      compaction_summary: "s".repeat(40_000), compaction_explicit: true
    })).rejects.toThrow("BROWSER_COMPACTION_SUMMARY_TOO_LARGE")
    // Malformed explicit shapes.
    await expect(f.turn(overBoundsFresh(), {
      compaction_summary: "   ", compaction_explicit: true
    })).rejects.toThrow("BROWSER_COMPACTION_SUMMARY_REQUIRED")
    await expect(f.turn(overBoundsFresh(), {
      compaction_summary: SUMMARY
    })).rejects.toThrow("BROWSER_COMPACTION_SUMMARY_REQUIRED")
    // Valid summary, insufficient plan (no middle to summarize).
    await expect(f.turn([
      { role: "user", content: "x".repeat(140_000) },
      { role: "user", content: "y".repeat(140_000) },
      { role: "user", content: "continue" }
    ], { compaction_summary: SUMMARY, compaction_explicit: true }))
      .rejects.toThrow("BROWSER_COMPACTION_INSUFFICIENT")
    // Over bounds with no summary at all.
    await expect(f.turn(overBoundsFresh()))
      .rejects.toThrow("BROWSER_BOUNDS_EXCEEDED")

    // Nothing was destroyed or dispatched; the old conversation is
    // still continuable on its own tab.
    expect(f.sends).toHaveLength(1)
    expect(oldPage.isClosed()).toBe(false)
    expect(f.entries()).toContain(oldEntry)
    expect(oldEntry.busy).toBe(false)
    f.scriptSend(async () => "old continuation answer")
    const continued = await f.turn([
      { role: "user", content: "old task" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: "next step" }
    ])
    expect(continued.text).toBe("old continuation answer")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].page).toBe(oldPage)
  } finally { await f.runtime.dispose() }
})

test("R7 bad summary never evicts another conversation at the tab bound", async () => {
  const f = await fixture({ maxConversations: 1 })
  try {
    f.scriptSend(async () => "kept answer")
    await f.turn([{ role: "user", content: "kept task" }],
      {}, { key: "session-kept", agent: AGENT })
    const keptEntry = f.entries()[0]
    const keptPage = keptEntry.page
    await expect(f.turn(overBoundsFresh(), {
      compaction_summary: "s".repeat(40_000), compaction_explicit: true
    }, { key: "session-new", agent: AGENT }))
      .rejects.toThrow("BROWSER_COMPACTION_SUMMARY_TOO_LARGE")
    expect(f.sends).toHaveLength(1)
    expect(keptPage.isClosed()).toBe(false)
    expect(f.entries()).toContain(keptEntry)
  } finally { await f.runtime.dispose() }
})

test("R7 explicit summary within bounds rolls over instead of being silently ignored", async () => {
  const f = await fixture()
  try {
    const messages = [
      { role: "system", content: "be precise" },
      ...Array.from({ length: 20 }, (_, i) => [
        { role: "user", content: `question ${i}` },
        { role: "assistant", content: `answer ${i}` }
      ]).flat(),
      { role: "user", content: "continue the task" }
    ]
    f.scriptSend(async () => "rolled over within bounds")
    const result = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    expect(result.text).toBe("rolled over within bounds")
    expect(result.compaction?.record?.summarized?.count).toBeGreaterThan(0)
    expect(f.sends).toHaveLength(1)
    expect(f.sends[0].prompt).toContain("Host compaction summary")
    expect(f.sends[0].prompt).toContain(SUMMARY)
    expect(f.sends[0].prompt).toContain("continue the task")
    expect(f.sends[0].prompt).not.toContain("question 0")
  } finally { await f.runtime.dispose() }
})

test("R7 explicit summary with nothing to summarize refuses precise and preserves the old conversation", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => "old answer")
    await f.turn([{ role: "user", content: "old task" }])
    const oldEntry = f.entries()[0]
    const oldPage = oldEntry.page
    await expect(f.turn([
      { role: "system", content: "be precise" },
      { role: "user", content: "brand new task" }
    ], { compaction_summary: SUMMARY, compaction_explicit: true }))
      .rejects.toThrow("BROWSER_COMPACTION_NOTHING_TO_SUMMARIZE")
    expect(f.sends).toHaveLength(1)
    expect(oldPage.isClosed()).toBe(false)
    expect(f.entries()).toContain(oldEntry)
    f.scriptSend(async () => "still here")
    const continued = await f.turn([
      { role: "user", content: "old task" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: "next step" }
    ])
    expect(continued.text).toBe("still here")
    expect(f.sends[1].page).toBe(oldPage)
  } finally { await f.runtime.dispose() }
})

test("R7 explicit summary on a live exact continuation refuses precise; plain continuation still works", async () => {
  const f = await fixture()
  try {
    f.scriptSend(async () => "first answer")
    await f.turn([{ role: "user", content: "first task" }])
    const entry = f.entries()[0]
    const page = entry.page
    // Exact retry of the completed turn plus a new explicit
    // summary is likewise refused precise, never cached-with-
    // summary-silently-dropped.
    await expect(f.turn([{ role: "user", content: "first task" }], {
      compaction_summary: SUMMARY, compaction_explicit: true
    })).rejects.toThrow(/BROWSER_CONVERSATION_CONFLICT:.*compaction|rollover/)
    expect(f.sends).toHaveLength(1)
    const continuation = [
      { role: "user", content: "first task" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second task" }
    ]
    await expect(f.turn(continuation, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })).rejects.toThrow(/BROWSER_CONVERSATION_CONFLICT:.*compaction|rollover/)
    expect(f.sends).toHaveLength(1)
    expect(page.isClosed()).toBe(false)
    expect(entry.busy).toBe(false)
    f.scriptSend(async () => "second answer")
    const result = await f.turn(continuation)
    expect(result.text).toBe("second answer")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].page).toBe(page)
  } finally { await f.runtime.dispose() }
})

test("R7 rollover keys: original-history retry is cached and original-history continuation continues", async () => {
  const f = await fixture()
  try {
    const messages = overBoundsHistory()
    f.scriptSend(async () => "rolled over")
    const result = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    expect(result.text).toBe("rolled over")
    expect(result.compaction?.record?.summarized?.count).toBeGreaterThan(0)
    const entry = f.entries()[0]
    const page = entry.page
    // Canonical pool keys are the effective (compacted) keys, and
    // the in-flight fingerprint names that same key space.
    expect(entry.request).toEqual(result.compaction.record.after.messageKeys)
    expect(entry.fingerprint).toBe(digest(JSON.stringify([AGENT, entry.request])))
    expect(entry.inFlightKeys).toEqual(entry.request)

    // Exact retry in the history the host presented (plus the same
    // explicit summary) is the cached answer, never a conflict or
    // a resend.
    const retry = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    expect(retry.text).toBe("rolled over")
    expect(retry.cached).toBe(true)
    expect(f.sends).toHaveLength(1)

    // Next turn in original history + answer + new user turn is an
    // exact continuation of the rollover tab: only the tail sends.
    f.scriptSend(async () => "follow-up answer")
    const followUp = await f.turn([
      ...messages,
      { role: "assistant", content: "rolled over" },
      { role: "user", content: "follow up please" }
    ])
    expect(followUp.text).toBe("follow-up answer")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].page).toBe(page)
    expect(f.sends[1].prompt).toContain("follow up please")
    expect(f.sends[1].prompt).not.toContain("Host compaction summary")
    expect(f.sends[1].prompt.length).toBeLessThan(2_000)
    // Expected keys advanced in the effective space.
    expect(entry.expected.slice(0, entry.request.length)).toEqual(entry.request)
    expect(messageKeys([{ role: "user", content: "follow up please" }])[0])
      .toBe(entry.request.at(-1))

    // The effective (compacted) presentation of the same history
    // is the same conversation too: both key spaces resolve to
    // the one canonical effective space.
    f.scriptSend(async () => "effective follow-up answer")
    const effective = await f.turn([
      ...entry.compactionAlias.effectiveMessages,
      { role: "assistant", content: "rolled over" },
      { role: "user", content: "follow up please" },
      { role: "assistant", content: "follow-up answer" },
      { role: "user", content: "one more step" }
    ])
    expect(effective.text).toBe("effective follow-up answer")
    expect(f.sends).toHaveLength(3)
    expect(f.sends[2].page).toBe(page)
    expect(f.sends[2].prompt).toContain("one more step")
  } finally { await f.runtime.dispose() }
})

test("R7 rollover tool call: tool result in original history continues the rollover tab", async () => {
  const f = await fixture()
  try {
    const messages = overBoundsHistory()
    f.scriptSend(async () => envelope({ path: "notes.txt" }))
    const first = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true, tools: TOOLS
    })
    expect(first.toolCall?.function?.name).toBe("read_file")
    const callId = first.toolCall.id
    f.scriptSend(async () => "used the tool result")
    const second = await f.turn([
      ...messages,
      { role: "assistant", content: null, tool_calls: [first.toolCall] },
      { role: "tool", tool_call_id: callId, name: "read_file",
        content: "file contents here" }
    ], { tools: TOOLS })
    expect(second.text).toBe("used the tool result")
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].prompt).toContain("file contents here")
    expect(f.sends[1].prompt).not.toContain("Host compaction summary")
  } finally { await f.runtime.dispose() }
})

test("R7 rollover pre-dispatch failure resumes the compacted seed, never the original transcript", async () => {
  const f = await fixture()
  try {
    const messages = overBoundsHistory()
    const realSend = f.runtime.sendTurn
    let attempts = 0
    f.runtime.sendTurn = async (page, options) => {
      attempts++
      if (attempts === 1)
        throw Object.assign(new Error("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY"),
          { notDispatched: true })
      return realSend(page, options)
    }
    f.scriptSend(async () => "resumed rollover answer")
    await expect(f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })).rejects.toThrow("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    const resumed = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    expect(resumed.text).toBe("resumed rollover answer")
    expect(f.sends).toHaveLength(1)
    expect(f.sends[0].prompt).toContain("Host compaction summary")
    expect(f.sends[0].prompt).not.toContain("question 0")
  } finally { await f.runtime.dispose() }
})

test("R7 different summary on a fresh rollover history re-rolls only after validation", async () => {
  const f = await fixture()
  try {
    const messages = overBoundsFresh()
    f.scriptSend(async () => "first rollover")
    await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    const firstEntry = f.entries()[0]
    const firstPage = firstEntry.page
    // A bad replacement summary preserves the rollover conversation.
    await expect(f.turn(messages, {
      compaction_summary: "s".repeat(40_000), compaction_explicit: true
    })).rejects.toThrow("BROWSER_COMPACTION_SUMMARY_TOO_LARGE")
    expect(firstPage.isClosed()).toBe(false)
    expect(f.entries()).toContain(firstEntry)
    expect(f.sends).toHaveLength(1)
    // A valid different summary is a deliberate fresh rollover.
    f.scriptSend(async () => "second rollover")
    const second = await f.turn(messages, {
      compaction_summary: "Replacement summary: start from here instead.",
      compaction_explicit: true
    })
    expect(second.text).toBe("second rollover")
    expect(second.compaction?.record?.summarized?.count).toBeGreaterThan(0)
    expect(f.sends).toHaveLength(2)
    expect(f.sends[1].prompt).toContain("Replacement summary")
    expect(f.sends[1].prompt).not.toContain(SUMMARY)
  } finally { await f.runtime.dispose() }
})

test("R7 uncertain rollover retry in original history reconciles the landed answer, no resend", async () => {
  const f = await fixture()
  try {
    const messages = overBoundsHistory()
    f.scriptSend(async () => { throw new Error("BROWSER_RESPONSE_TIMEOUT") })
    await expect(f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })).rejects.toThrow(/BROWSER_RESPONSE_TIMEOUT|BROWSER_TURN_UNCERTAIN/)
    expect(f.sends).toHaveLength(1)
    const entry = f.entries()[0]
    expect(entry.page.isClosed()).toBe(false)
    // The answer lands on the tab after the host timeout.
    entry.page.state.answers.push("late landed rollover answer")
    const landed = await f.turn(messages, {
      compaction_summary: SUMMARY, compaction_explicit: true
    })
    expect(landed.text).toBe("late landed rollover answer")
    expect(landed.dispatchCount).toBe(0)
    expect(f.sends).toHaveLength(1)
  } finally { await f.runtime.dispose() }
})
