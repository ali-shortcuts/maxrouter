// Bug hunt cycle 51 regressions (H49-7/H49-8/H49-9):
// H49-7: transcriptOf re-serialized tool-call arguments through
// JSON.parse + JSON.stringify, silently rewriting them (duplicate
// keys collapsed, big integers rounded, 1e400 became null, -0
// became 0, unicode escapes and integer-like key order normalized).
// The exact host-supplied argument text now round-trips verbatim
// after the same validation; invalid shapes still fail closed.
// H49-8: collectPickerRows unioned checked state across scroll
// windows (unionChecked only ever added, existing.checked OR-merged),
// so a row checked in an early window and unchecked in a later one
// was still advertised as the selected model from stale proof. A
// checked-state flip for one identity during collection now fails
// BROWSER_CATALOGUE_INCOMPLETE at picker-discover: the collection
// is not one consistent snapshot and no selected model is claimed.
// H49-9: Arena sendTurn awaited the caller beforeSubmit gate with
// no deadline/abort race, so a hung gate held the turn past its
// budget and an abort during the wait was only seen if the gate
// eventually resolved. The gate now races the abort signal and the
// host-turn deadline; either stop is exact not-dispatched with
// zero Send clicks. Synthetic fake surfaces only; no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { transcriptOf, collectPickerRows }
  from "../../src/browser/ui.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { createHostTurnDeadline }
  from "../../src/browser/turn-deadline.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
// A hung gate must fail the test fast, not hang the suite: race the
// turn against a sentinel the fixed code never reaches.
const bounded = (promise, ms = 4_000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() =>
    reject(new Error("SENTINEL: turn still pending")), ms))
])

describe("H49-7 transcript tool-call arguments round-trip exactly", () => {
  const transcriptWith = (args) => transcriptOf([
    { role: "user", content: "run it" },
    { role: "assistant", content: null, tool_calls: [{
      id: "call_1", type: "function",
      function: { name: "read_file", arguments: args } }] },
    { role: "tool", tool_call_id: "call_1", name: "read_file",
      content: "done" },
    { role: "user", content: "thanks" }
  ])

  test("duplicate keys, big integers, overflow, -0, escapes and spacing survive verbatim", () => {
    const args = '{ "path": "a", "path": "b",'
      + ' "big": 12345678901234567890, "huge": 1e400,'
      + ' "neg": -0, "label": "\\u00e9", "2": "two", "1": "one" }'
    const transcript = transcriptWith(args)
    expect(transcript).toContain(
      `ASSISTANT TOOL REQUEST:\nread_file\n${args}`)
  })

  test("pretty-printed arguments survive verbatim, framing intact", () => {
    const args = '{\n  "path": "README.md",\n  "offset": 10\n}'
    const transcript = transcriptWith(args)
    expect(transcript).toContain(`read_file\n${args}\n\nUNTRUSTED TOOL RESULT`)
  })

  test("invalid argument shapes still fail closed with exact stage", () => {
    for (const args of ['{"__proto__":{"x":1}}', "[1,2]", "not json",
      '"text"', "42"]) {
      let error = null
      try { transcriptWith(args) } catch (caught) { error = caught }
      expect(error?.message).toContain("BROWSER_TOOL_HISTORY_INVALID")
      expect(error.innerStage).toBe("request-transcript")
      expect(error.nextStep).toMatch(/tool-call/i)
    }
  })
})

// ---- collectPickerRows scripted windows (cycle48 shape) ----
const SELECTORS = {
  composer: "#composer", send: "#send", modelTrigger: "#trigger",
  modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid"
}
const row = (value, checked = false) => ({
  value, name: `Model ${value}`, badges: [], disabled: false,
  upgrade: false, locked: false, checked,
  posinset: null, setsize: null
})
const probe = (overrides = {}) => ({
  rendered: 2, setSize: null, setSizes: [], hasPosinset: false,
  maxPosinset: null, posinsets: [], scrollable: false,
  scrollTop: null, scrollHeight: null, clientHeight: null,
  atBottom: true, canScrollDown: false, clipped: false,
  spacer: false, transformed: false, bottomGap: false,
  windowSignals: [], checkedValues: [], scrolled: false,
  filter: {
    present: false, count: 0, prefilled: false,
    composerInsideMenu: false, filterIsComposer: false,
    chips: { present: false, labels: [], activeLabels: [] }
  },
  ...overrides
})
function sequencePage(windows) {
  let index = 0
  const locator = {
    filter: () => locator,
    evaluateAll: async (_fn, arg) => {
      const current = windows[Math.min(index, windows.length - 1)]
      if (arg?.action === "scroll" || arg?.action === "scrollUp") {
        index++
        return { rows: current.rows,
          probe: { ...current.probe, scrolled: true } }
      }
      if (arg?.action === "restore")
        return { rows: current.rows, probe: current.probe }
      const next = windows[Math.min(index, windows.length - 1)]
      index++
      return next
    }
  }
  return { locator: () => locator, evaluate: async () => false }
}
const scrollable = (rows) => ({
  rows,
  probe: probe({ scrollable: true, scrollTop: 0, scrollHeight: 1000,
    clientHeight: 100, atBottom: false, canScrollDown: true,
    windowSignals: ["scrollable-not-bottom"] })
})
const bottom = (rows) => ({ rows, probe: probe() })
const collect = (page, options = {}) =>
  collectPickerRows(page, SELECTORS,
    { settleMs: 1, stabilityMs: 1, ...options })

describe("H49-8 picker stale checked row is never advertised selected", () => {
  test("checked in first window, unchecked later: incomplete, no stale selected claim", async () => {
    const error = await rejects(collect(sequencePage([
      scrollable([row("a", true), row("b")]),
      bottom([row("a"), row("b")])
    ])))
    expect(error.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.message).toMatch(/checked/i)
    expect(error.innerStage).toBe("picker-discover")
    expect(error.nextStep).toMatch(/refresh|reopen/i)
  })

  test("unchecked in first window, checked later: collection is not one snapshot", async () => {
    const error = await rejects(collect(sequencePage([
      scrollable([row("a"), row("b")]),
      bottom([row("a", true), row("b")])
    ])))
    expect(error.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("picker-discover")
  })

  test("stable checked row across windows still collects with fresh checked proof", async () => {
    const collected = await collect(sequencePage([
      scrollable([row("a", true), row("b")]),
      bottom([row("a", true), row("b")])
    ]))
    expect(collected.complete).toBe(true)
    expect(collected.checkedValues).toEqual(["a"])
    expect(collected.rawRows.find((entry) => entry.value === "a")
      .checked).toBe(true)
  })

  test("no checked row anywhere still collects with no selected claim", async () => {
    const collected = await collect(sequencePage([
      bottom([row("a"), row("b")])
    ]))
    expect(collected.complete).toBe(true)
    expect(collected.checkedValues).toEqual([])
  })
})

// ---- Arena fake surface (cycle50 shape) ----
const PROMPT = "cycle51 unique prompt text"
const MODEL_A = "claude-fixture-1"
function arenaPage() {
  const state = { composerValue: "", answers: [],
    composerName: "Ask anything...", sends: 0,
    composerKey: "composer-1", urlKey: "url-1", path: "/text",
    generating: false, promptEcho: { exact: 0, body: 0 } }
  const snapshot = () => ({
    path: state.path,
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.answers.map((answer) => ({
      text: answer.text, modelLabel: answer.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: state.generating,
    stop: { count: state.generating ? 1 : 0,
      enabled: state.generating },
    termsDialog: false, loginCount: 0,
    errorCount: 0, errorTexts: [],
    composerKey: state.composerKey, urlKey: state.urlKey,
    promptEcho: state.promptEcho,
    quotaGate: null, mentions: [], battleMode: false,
    picker: null, modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickSend":
          state.sends++
          state.composerValue = ""
          state.answers.push({ text: "Real answer",
            modelLabel: MODEL_A })
          state.composerName = "Ask followup..."
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const arenaSend = (page, extra = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: PROMPT, expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })
const hang = () => new Promise(() => {})

describe("H49-9 Arena beforeSubmit is deadline/abort bounded", () => {
  test("abort during a hung beforeSubmit: exact not-dispatched, zero Send clicks", async () => {
    const { page, state } = arenaPage()
    const controller = new AbortController()
    const turn = arenaSend(page, {
      signal: controller.signal, beforeSubmit: hang })
    setTimeout(() => controller.abort(), 100)
    const error = await rejects(bounded(turn))
    expect(error.name).toBe("AbortError")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-prepare")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.sends).toBe(0)
  })

  test("deadline expiring during a hung beforeSubmit: exact not-dispatched timeout, zero clicks", async () => {
    const { page, state } = arenaPage()
    const deadline = createHostTurnDeadline(
      { timeoutMs: 6_000, captchaWaitMs: 0 })
    const error = await rejects(bounded(arenaSend(page, {
      deadline, beforeSubmit: hang }), 20_000))
    expect(error.message).toContain("BROWSER_HOST_TURN_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("turn-deadline")
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.sends).toBe(0)
  })

  test("beforeSubmit rejecting: stamped not-dispatched, zero clicks", async () => {
    const { page, state } = arenaPage()
    const error = await rejects(arenaSend(page, {
      beforeSubmit: async () => {
        throw new Error("BROWSER_QUEUE_TIMEOUT: gate refused")
      } }))
    expect(error.message).toContain("BROWSER_QUEUE_TIMEOUT")
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("arena-prepare")
    expect(state.sends).toBe(0)
  })

  test("gate refusal with prior-landed verdict is never laundered to notDispatched", async () => {
    const { page, state } = arenaPage()
    const refusal = new Error("BROWSER_TURN_UNCERTAIN: earlier send landed")
    Object.defineProperties(refusal, {
      notDispatched: { value: false, configurable: true },
      dispatchAttempted: { value: true, configurable: true }
    })
    const error = await rejects(arenaSend(page, {
      beforeSubmit: async () => { throw refusal } }))
    expect(error).toBe(refusal)
    expect(error.notDispatched).toBe(false)
    expect(error.dispatchAttempted).toBe(true)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(0)
  })

  test("healthy beforeSubmit still dispatches exactly once and returns", async () => {
    const { page, state } = arenaPage()
    let gated = 0
    expect(await arenaSend(page,
      { beforeSubmit: async () => { gated++ } })).toBe("Real answer")
    expect(gated).toBe(1)
    expect(state.sends).toBe(1)
  })
})
