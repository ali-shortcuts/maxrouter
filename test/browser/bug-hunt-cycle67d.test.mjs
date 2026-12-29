// Bug hunt cycle 67 lane D regressions (H65-5, H65-2):
// H65-5: the ui model-label fast path ignored an open menu's
// checked contradiction — trigger label named Model A while the
// owned open picker marked Model B checked, and Model A was
// accepted as current (wrong model). Preserve now refuses
// not-dispatched at conflict-model-unproven; a non-preserve
// selection falls through to the full click path and re-proves.
// H65-2: the Arena fresh-turn identity pin (composer element OR
// path) was neither sufficient nor necessary — busy beside a
// reused composer in a foreign thread (no prompt echo) served the
// foreign answer, while the genuine turn that remounted the
// composer and landed on its conversation URL before the first
// poll was refused despite its prompt echo. Activity evidence now
// needs both pins, or echo sampled beside busy/streaming on the
// exact composer+URL pair that serves.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { selectModel } from "../../src/browser/ui.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

// --- H65-5 ui label fast path vs checked contradiction ---
function pickerPage({ checked = ["Model B"], label = "Model A" } = {}) {
  const state = { label, open: true, checked: new Set(checked),
    rowClicks: [], triggerClicks: 0 }
  const box = { viewportArea: 100, near: false, anchorSeen: false,
    sharedDepth: 99, distance: 999, labelKind: 0, disabled: false,
    readOnly: false }
  const names = ["Model A", "Model B"]
  const rows = () => names.map((name) => ({
    value: name, name, badges: [], disabled: false, upgrade: false,
    locked: false, checked: state.checked.has(name),
    posinset: null, setsize: null }))
  const probe = () => ({ rendered: 2, setSize: null, setSizes: [],
    hasPosinset: false, maxPosinset: null, posinsets: [],
    scrollable: false, scrollTop: null, scrollHeight: null,
    clientHeight: null, atBottom: true, canScrollDown: false,
    clipped: false, spacer: false, transformed: false,
    bottomGap: false, windowSignals: [],
    checkedValues: [...state.checked], scrolled: false,
    filter: { present: false, count: 0, prefilled: false,
      composerInsideMenu: false, filterIsComposer: false,
      chips: { present: false, labels: [], activeLabels: [] } } })
  const trigger = { filter: () => trigger, count: async () => 1,
    evaluate: async () => box,
    innerText: async () => state.label,
    getAttribute: async (name) =>
      name === "aria-expanded" ? String(state.open) : null,
    click: async () => { state.triggerClicks++; state.open = true } }
  const rowLoc = names.map((name) => ({
    innerText: async () => name,
    evaluate: async () => true,
    isEnabled: async () => true,
    getAttribute: async (attr) => attr === "aria-checked"
      ? String(state.checked.has(name)) : null,
    click: async () => {
      state.rowClicks.push(name)
      state.checked = new Set([name])
      state.label = name
      state.open = false
    } }))
  const options = { filter: () => options,
    count: async () => state.open ? 2 : 0,
    // collectPickerRows passes an arg; the single-container proof
    // does not.
    evaluateAll: async (_fn, arg) => arg !== undefined
      ? { rows: rows(), probe: probe() }
      : { containers: 1, outside: 0 },
    nth: (index) => rowLoc[index],
    first: () => ({ waitFor: async () => {} }) }
  const page = { url: () => "https://duck.ai/",
    locator: (selector) => selector === "#trigger" ? trigger : options,
    keyboard: { press: async () => { state.open = false } } }
  const selectors = { composer: "textarea", send: "#send",
    modelTrigger: "#trigger", modelOptions: "[role=option]",
    modelIdAttribute: "text" }
  const model = { value: "Model A", name: "Model A",
    fullName: "Model A", labelUnique: true, scope: {} }
  return { page, state, selectors, model }
}
const site = { id: "duckai", url: "https://duck.ai/" }

describe("H65-5 label fast path vs open-menu checked contradiction", () => {
  test("preserve: label Model A, checked Model B refuses not-dispatched, zero row clicks", async () => {
    const { page, state, selectors, model } = pickerPage()
    const error = await rejects(selectModel(page, selectors, model,
      { preserveCurrent: true, site }))
    expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-model-unproven")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
    expect(state.rowClicks).toEqual([])
  })

  test("preserve: two checked rows refuse not-dispatched", async () => {
    const { page, state, selectors, model } =
      pickerPage({ checked: ["Model A", "Model B"] })
    const error = await rejects(selectModel(page, selectors, model,
      { preserveCurrent: true, site }))
    expect(error.innerStage).toBe("conflict-model-unproven")
    expect(error.notDispatched).toBe(true)
    expect(state.rowClicks).toEqual([])
  })

  test("preserve: checked row matches label, accepted with zero clicks", async () => {
    const { page, state, selectors, model } =
      pickerPage({ checked: ["Model A"] })
    await selectModel(page, selectors, model,
      { preserveCurrent: true, site })
    expect(state.rowClicks).toEqual([])
  })

  test("preserve: no checked row, label proof stands", async () => {
    const { page, state, selectors, model } =
      pickerPage({ checked: [] })
    await selectModel(page, selectors, model,
      { preserveCurrent: true, site })
    expect(state.rowClicks).toEqual([])
  })

  test("non-preserve contradiction: falls through, clicks exact target, re-proves label", async () => {
    const { page, state, selectors, model } = pickerPage()
    await selectModel(page, selectors, model, { site })
    expect(state.rowClicks).toEqual(["Model A"])
    expect(state.checked).toEqual(new Set(["Model A"]))
    expect(state.label).toBe("Model A")
  })
})

// --- H65-2 Arena fresh-turn identity pin ---
const PROMPT = "hello prompt here"
function arenaPage(onPoll) {
  let phase = "pre", postPolls = 0
  const snap = () => {
    const base = {
      path: "/text",
      mode: { count: 1, current: "Chat", nameKind: "mode" },
      modality: { count: 1, current: "Text" },
      modelTrigger: { count: 1 },
      composer: { count: 1, name: "Ask anything...", value: "",
        editable: true, attachmentCount: 0, attachmentKinds: [] },
      send: { count: 0, enabled: false },
      newChat: { count: 1, kind: "button" },
      answers: [], answersAmbiguous: 0, generatingText: false,
      stop: { count: 0, enabled: false }, termsDialog: false,
      loginCount: 0, errorCount: 0, errorTexts: [],
      composerKey: "K1", urlKey: "U1",
      promptEcho: { exact: 0, body: 0 }, quotaGate: null,
      mentions: [], battleMode: false, picker: null,
      modeOptions: [], modalityOptions: []
    }
    if (phase === "filled") {
      base.composer.value = PROMPT
      base.send = { count: 1, enabled: true }
    }
    if (phase === "post") {
      postPolls++
      onPoll(base, postPolls)
    }
    return structuredClone(base)
  }
  const page = {
    url: () => "https://arena.ai/text", isClosed: () => false,
    keyboard: { press: async () => {} },
    async evaluate(_fn, arg) {
      if (typeof arg === "string") return false
      const { action } = arg
      if (action === "snapshot") return snap()
      if (action === "fillComposer") {
        phase = "filled"
        return { ok: true, what: action, count: 1, value: arg.arg.text }
      }
      if (action === "clickSend") {
        phase = "post"
        return { ok: true, what: action, count: 1 }
      }
      return { ok: true, what: action, count: 1 }
    }
  }
  return page
}
const arenaSend = (page) => {
  const driver = createArenaCandidateDriver()
  driver.bindContext({ section: "text", modelLabel: "claude-1",
    freshStart: true })
  return driver.sendTurn(page, { prompt: PROMPT, expectedAnswers: 0,
    section: "text", timeoutMs: 10_000 })
}
const land = (base, text) => {
  base.composer.name = "Ask followup..."
  base.answers = [{ text, modelLabel: "claude-1",
    actions: { like: true, dislike: true, copy: true, retry: true } }]
}
const busy = (base) => {
  base.generatingText = true
  base.stop = { count: 1, enabled: true }
  base.composer.name = "Ask followup..."
}

describe("H65-2 Arena fresh-turn identity pin", () => {
  test("foreign busy beside reused composer, path moved, no echo: refused, never served", async () => {
    const page = arenaPage((base, poll) => {
      base.path = "/chat/foreign-thread"
      base.urlKey = "U2"
      base.composerKey = "K1"
      if (poll === 1) busy(base)
      else land(base, "FOREIGN ANSWER")
    })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
  })

  test("foreign busy beside generic fresh path, composer remounted, no echo: refused", async () => {
    const page = arenaPage((base, poll) => {
      base.composerKey = "K2-foreign"
      if (poll === 1) busy(base)
      else land(base, "FOREIGN ANSWER")
    })
    const error = await rejects(arenaSend(page))
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })

  test("genuine remount + conversation URL before first poll, echo beside busy: served", async () => {
    const page = arenaPage((base, poll) => {
      base.path = "/chat/our-thread"
      base.urlKey = "U2"
      base.composerKey = "K2-remounted"
      base.promptEcho = { exact: 1, body: 1 }
      if (poll === 1) busy(base)
      else land(base, "OUR ANSWER")
    })
    expect(await arenaSend(page)).toBe("OUR ANSWER")
  })

  test("genuine echo beside streaming growth on remounted pair: served", async () => {
    const page = arenaPage((base, poll) => {
      base.path = "/chat/our-thread"
      base.urlKey = "U2"
      base.composerKey = "K2-remounted"
      base.promptEcho = { exact: 1, body: 1 }
      if (poll === 1) { busy(base); land(base, "Our ans") }
      else if (poll === 2) { busy(base); land(base, "Our answer gro") }
      else land(base, "Our answer grown")
    })
    expect(await arenaSend(page)).toBe("Our answer grown")
  })

  test("echo alone beside foreign pair, no busy sampled: still refused (H52-2)", async () => {
    const page = arenaPage((base) => {
      base.path = "/chat/foreign-thread"
      base.urlKey = "U2"
      base.composerKey = "K2-foreign"
      base.promptEcho = { exact: 1, body: 1 }
      land(base, "FOREIGN ANSWER")
    })
    const error = await rejects(arenaSend(page))
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })

  test("foreign streaming beside reused composer, no strong prefix, no echo: refused", async () => {
    const page = arenaPage((base, poll) => {
      base.path = "/chat/foreign-thread"
      base.urlKey = "U2"
      base.composerKey = "K1"
      if (poll === 1) { busy(base); land(base, "Foreign ans") }
      else land(base, "Foreign answer grown")
    })
    const error = await rejects(arenaSend(page))
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })

  test("candidate prefix beside both pins, growth beside composer pin as path lands: served", async () => {
    const page = arenaPage((base, poll) => {
      base.composer.value = "next question"
      if (poll === 1) land(base, "par")
      else {
        base.path = "/chat/our-thread"
        base.urlKey = "U2"
        land(base, "partial answer, now complete")
      }
    })
    expect(await arenaSend(page)).toBe("partial answer, now complete")
  })

  test("genuine both pins, busy then clear, no echo: served", async () => {
    const page = arenaPage((base, poll) => {
      if (poll === 1) busy(base)
      else land(base, "OUR ANSWER")
    })
    expect(await arenaSend(page)).toBe("OUR ANSWER")
  })
})
