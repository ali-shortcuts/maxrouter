// Bug hunt cycle 84 fixer lane B regressions (H83-11, H83-12,
// H83-13), Arena candidate driver only:
// - H83-11: #collectPicker proved picker scope (empty search,
//   exact pressed filter) once, then unioned up to 32 scroll
//   windows without re-proving it, so a filter/search/mode/
//   modality change mid-collection unioned foreign-scope rows
//   into the catalogue. Every window now re-proves scope (and
//   the human gate) before its rows are unioned or scrolled.
// - H83-12: freshChat/selectExact/discoverCatalogue accepted no
//   signal/deadline, so standalone calls could not be aborted or
//   budget-bounded. They now accept {signal, deadline, timeoutMs}
//   and run inside the turn context #dom already honours; delay
//   aborts surface as precise staged verdicts, never raw reasons.
// - H83-13: section/mode/modality clicks ran before any
//   human-gate verdict (freshChat switched section before its
//   named-stop checks; #ensureSection never checked). The gate
//   verdict now precedes every such click and is re-proved on
//   each settle snapshot before the next click.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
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
const row = (rawName, extra = {}) => ({ rawName, selected: false,
  disabled: false, setSize: null, ...extra })
const filters = (pressed) => ["Text", "Code", "Image", "Search"]
  .map((name) => ({ name, pressed: name === pressed,
    count: 1, disabled: false }))

// Scripted Arena surface. `windows` scripts picker scroll windows
// (each entry overrides picker fields for that window); scroll
// advances to the next window. Gate flags ride state.
function arenaPage({ windows = null, ...initial } = {}) {
  const state = { mode: "Chat", modality: "Text", pickerOpen: false,
    modeOptions: [], modalityOptions: [], termsDialog: false,
    loginCount: 0, quotaGate: null, challenge: false,
    generating: false, answers: [], composerName: "Ask anything",
    composerValue: "", composerKey: "k1", path: "/",
    windowIndex: 0, actions: [], keys: [], ...initial }
  const picker = () => {
    if (!state.pickerOpen) return null
    const win = windows?.[Math.min(state.windowIndex,
      windows.length - 1)] ?? {}
    return { dialogCount: 1, searchCount: 1, searchValue: "",
      filters: filters("Text"),
      rows: [row("GPT-5", { selected: true, setSize: 1 })],
      scroll: { scrollable: false, scrollerDetected: true,
        atBottom: true }, ...win }
  }
  const snap = () => structuredClone({
    path: state.path,
    mode: { count: 1, current: state.mode },
    modality: { count: 1, current: state.modality },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName,
      value: state.composerValue, editable: true,
      attachmentCount: 0 },
    send: { count: 0, enabled: false },
    newChat: { count: 1 }, answers: state.answers,
    answersAmbiguous: 0, generatingText: state.generating,
    stop: { count: state.generating ? 1 : 0,
      enabled: state.generating },
    termsDialog: state.termsDialog, loginCount: state.loginCount,
    quotaGate: state.quotaGate, mentions: [],
    composerKey: state.composerKey, urlKey: "u1",
    promptEcho: { exact: 0, body: 0 }, picker: picker(),
    modeOptions: state.modeOptions,
    modalityOptions: state.modalityOptions })
  const page = {
    url: () => "https://arena.ai/", isClosed: () => false,
    keyboard: { press: async (key) => {
      state.keys.push(key)
      if (key === "Escape") {
        state.pickerOpen = false
        state.modeOptions = []; state.modalityOptions = []
      }
    } },
    async evaluate(_fn, arg) {
      if (typeof arg === "string") return state.challenge
      const { action, arg: inner = {} } = arg
      if (action.startsWith("__arenaGate"))
        return { ok: true, what: action, registered: true }
      state.actions.push(action)
      state.onAction?.(action, state)
      switch (action) {
        case "snapshot": return snap()
        case "clickModeTrigger":
          state.modeOptions = [{ title: "Chat", disabled: false },
            { title: "Agent", disabled: false }]
          return { ok: true, what: action, count: 1 }
        case "clickModeOption":
          state.mode = inner.title; state.modeOptions = []
          return { ok: true, what: action, count: 1 }
        case "clickModalityTrigger":
          state.modalityOptions = ["Text", "Code"]
            .map((title) => ({ title, disabled: false }))
          return { ok: true, what: action, count: 1 }
        case "clickModalityOption":
          state.modality = inner.title; state.modalityOptions = []
          return { ok: true, what: action, count: 1 }
        case "clickModelTrigger":
          state.pickerOpen = true
          return { ok: true, what: action, count: 1 }
        case "scrollPicker":
          state.windowIndex++
          return { ok: true, what: action, scrollable: true,
            scrollerDetected: true, moved: true, atBottom: false }
        case "clickNewChat":
          state.answers = []; state.composerName = "Ask anything"
          state.composerKey = "k2"; state.path = "/c/new"
          return { ok: true, what: action, count: 1 }
        default:
          return { ok: true, what: action, count: 1 }
      }
    }
  }
  return { page, state }
}
const clicks = (state) => state.actions.filter((a) => a !== "snapshot")
const scrollWindow = (rows, extra = {}) => ({
  rows, scroll: { scrollable: true, scrollerDetected: true,
    atBottom: false }, ...extra })

describe("H83-11 picker scope re-proved per scroll window", () => {
  const twoWindows = (second) => arenaPage({ windows: [
    scrollWindow([row("GPT-5", { selected: true, setSize: 2 })]),
    second ] })
  const discover = (page) => createArenaCandidateDriver()
    .discoverCatalogue(page, { mode: "Chat", modality: "Text" })

  test("filter scope flipping mid-collection refuses, foreign rows never unioned", async () => {
    const { page, state } = twoWindows(scrollWindow(
      [row("CodeOnly-1", { setSize: 2 })],
      { filters: filters("Code") }))
    const error = await rejects(discover(page))
    expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("arena-identity-picker-scope")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/filter scope changed during scroll window 2/)
    expect(error.nextStep).toMatch(/picker filter/)
    expect(clicks(state)).not.toContain("clickPickerRow")
  })

  test("search prefilling mid-collection refuses at arena-picker-search", async () => {
    const { page } = twoWindows(scrollWindow(
      [row("GPT-5 Mini", { setSize: 2 })], { searchValue: "mini" }))
    const error = await rejects(discover(page))
    expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("arena-picker-search")
    expect(error.message).toMatch(/search became prefilled during scroll window 2/)
  })

  test("modality drifting mid-collection refuses at arena-identity-section", async () => {
    const { page, state } = twoWindows(scrollWindow(
      [row("CodeOnly-1", { setSize: 2 })]))
    state.onAction = (action, s) => {
      if (action === "scrollPicker") s.modality = "Code"
    }
    const error = await rejects(discover(page))
    expect(error.code).toBe("BROWSER_CATALOGUE_INCOMPLETE")
    expect(error.innerStage).toBe("arena-identity-section")
    expect(error.message).toMatch(/mode\/modality scope changed/)
  })

  test("Terms gate landing mid-collection stops before further scroll", async () => {
    const { page, state } = twoWindows(scrollWindow(
      [row("GPT-5 Mini", { setSize: 2 })]))
    state.onAction = (action, s) => {
      if (action === "scrollPicker") s.termsDialog = true
    }
    const error = await rejects(discover(page))
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.humanChoiceRequired).toBe(true)
    expect(state.actions.filter((a) => a === "scrollPicker"))
      .toHaveLength(1)
  })

  test("control: stable scope across windows still collects completely", async () => {
    const { page } = twoWindows(scrollWindow(
      [row("GPT-5 Mini", { setSize: 2 })],
      { scroll: { scrollable: true, scrollerDetected: true,
          atBottom: true } }))
    const models = await discover(page)
    expect(models.size).toBe(2)
    expect(models.catalogue.complete).toBe(true)
  })
})

describe("H83-13 human-gate verdict before section clicks", () => {
  test("freshChat under Terms clicks nothing (no section switch first)", async () => {
    const { page, state } = arenaPage({ modality: "Code",
      termsDialog: true })
    const error = await rejects(createArenaCandidateDriver()
      .freshChat(page, "text"))
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.notDispatched).toBe(true)
    expect(clicks(state)).toEqual([])
  })

  test("discover under challenge clicks nothing", async () => {
    const { page, state } = arenaPage({ mode: "Agent",
      challenge: true })
    const error = await rejects(createArenaCandidateDriver()
      .discoverCatalogue(page, { mode: "Chat", modality: "Text" }))
    expect(error.code).toBe("BROWSER_CAPTCHA_REQUIRED")
    expect(error.innerStage).toBe("gate-challenge")
    expect(error.challengeWaiting).toBe(true)
    expect(clicks(state)).toEqual([])
  })

  test("activateSection under login/quota clicks nothing", async () => {
    for (const [flags, code, stage] of [
      [{ loginCount: 1 }, "BROWSER_LOGIN_REQUIRED", "gate-login"],
      [{ quotaGate: "limit" }, "BROWSER_SITE_ERROR", "gate-quota"]]) {
      const { page, state } = arenaPage({ modality: "Code", ...flags })
      const bound = createArenaCandidateDriver(
        { resolvePage: async () => page })
      const gateError = await rejects(bound.activateSection("text"))
      expect(gateError.code).toBe(code)
      expect(gateError.innerStage).toBe(stage)
      expect(gateError.notDispatched).toBe(true)
      expect(clicks(state)).toEqual([])
    }
  })

  test("gate landing between modality trigger and option stops the option click", async () => {
    const { page, state } = arenaPage({ modality: "Code" })
    state.onAction = (action, s) => {
      if (action === "clickModalityTrigger") s.termsDialog = true
    }
    const error = await rejects(createArenaCandidateDriver()
      .freshChat(page, "text"))
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(clicks(state)).toEqual(["clickModalityTrigger"])
  })

  test("control: gate-clear section switch and fresh chat still work", async () => {
    const { page, state } = arenaPage({ modality: "Code",
      answers: [{ text: "old", modelLabel: "GPT-5" }],
      composerName: "Ask followup" })
    const result = await createArenaCandidateDriver()
      .freshChat(page, "text")
    expect(result).toEqual({ fresh: true, section: "text" })
    expect(clicks(state)).toContain("clickModalityOption")
    expect(clicks(state)).toContain("clickNewChat")
  })
})

describe("H83-12 signal/deadline bounds on standalone calls", () => {
  test("pre-aborted signal: freshChat/selectExact/discover click nothing, exact stages", async () => {
    for (const [run, stage] of [
      [(d, p, signal) => d.freshChat(p, "text", { signal }),
        "new-chat"],
      [(d, p, signal) => d.selectExact(p, "GPT-5", "text", { signal }),
        "arena-select"],
      [(d, p, signal) => d.discoverCatalogue(p,
        { mode: "Chat", modality: "Text" }, { signal }),
        "arena-discover"]]) {
      const { page, state } = arenaPage()
      const controller = new AbortController()
      controller.abort()
      const error = await rejects(run(createArenaCandidateDriver(),
        page, controller.signal))
      expect(error.code).toBe("BROWSER_CANCELLED")
      expect(error.innerStage).toBe(stage)
      expect(error.notDispatched).toBe(true)
      expect(error.nextStep).toMatch(/nothing was dispatched/)
      expect(state.actions).toEqual([])
    }
  })

  test("expired deadline: discover refuses before any click with staged timeout", async () => {
    const { page, state } = arenaPage()
    const deadline = createHostTurnDeadline({ timeoutMs: 1 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const error = await rejects(createArenaCandidateDriver()
      .discoverCatalogue(page, { mode: "Chat", modality: "Text" },
        { deadline }))
    expect(error.code ?? error.message).toMatch(/BROWSER_HOST_TURN_TIMEOUT/)
    expect(error.innerStage).toBe("arena-discover")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/nothing was dispatched/)
    expect(state.actions).toEqual([])
  })

  test("abort during freshChat busy wait rejects promptly, staged, no New Chat click", async () => {
    const { page, state } = arenaPage({ generating: true })
    const controller = new AbortController()
    const started = Date.now()
    const pending = createArenaCandidateDriver()
      .freshChat(page, "text", { signal: controller.signal })
    setTimeout(() => controller.abort(), 60)
    const error = await rejects(pending)
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(error.code).toBe("BROWSER_CANCELLED")
    expect(error.innerStage).toBe("conversation-busy")
    expect(error.notDispatched).toBe(true)
    expect(clicks(state)).not.toContain("clickNewChat")
  })

  test("timeoutMs bounds a standalone discovery stuck scrolling", async () => {
    const windows = Array.from({ length: 40 }, (_, i) =>
      scrollWindow([row(`GPT-${i + 1}`, { setSize: 512 })]))
    const { page } = arenaPage({ windows })
    const started = Date.now()
    const error = await rejects(createArenaCandidateDriver()
      .discoverCatalogue(page, { mode: "Chat", modality: "Text" },
        { timeoutMs: 300 }))
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(error.message).toMatch(/BROWSER_HOST_TURN_TIMEOUT|exceeded its/)
    expect(error.notDispatched).toBe(true)
  })

  test("control: signal/deadline supplied and clear, discovery succeeds", async () => {
    const { page } = arenaPage()
    const models = await createArenaCandidateDriver()
      .discoverCatalogue(page, { mode: "Chat", modality: "Text" },
        { signal: new AbortController().signal,
          deadline: createHostTurnDeadline({ timeoutMs: 30_000 }) })
    expect(models.size).toBe(1)
    expect(models.catalogue.complete).toBe(true)
  })
})
