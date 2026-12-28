// Bug hunt cycle 56 Arena regressions (H55-1, H55-3, H55-7, H55-9):
// H55-1: a bounded mutating evaluate that only ran after the driver
// returned its not-dispatched timeout verdict could still click or
// fill late. Mutating evaluates now carry the bound into the page
// and refuse stale before any click/edit, with exact stage/next step.
// H55-3: closeDialogs sent Escape unbounded, including over a Terms,
// challenge or login gate. Escape is now gate-checked and bounded.
// H55-7: answers() dropped Like buttons whose scope was ambiguous,
// silently under-counting answers. Ambiguous scopes fail closed.
// H55-9: the label canonicalizer regex backtracked on unbounded
// page-controlled names. Oversized names fail closed and the
// ID-token test is a linear scan with the old semantics.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver, canonicalArenaModelLabel,
  arenaLabelMatches } from "../../src/browser/arena-driver.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

describe("H55-9 Arena label canonicalizer is bounded and linear", () => {
  test("legit labels keep exact semantics", () => {
    expect(canonicalArenaModelLabel("Anthropic claude-fixture-1"))
      .toBe("claude-fixture-1")
    expect(canonicalArenaModelLabel("OpenAI GPT-5 Mini"))
      .toBe("GPT-5 Mini")
    expect(canonicalArenaModelLabel("Max Router")).toBe("Max Router")
    // H79-10: "Vendor" is not a known vendor prefix, so it stays
    // part of the identity instead of dropping to the bare ID.
    expect(canonicalArenaModelLabel("Vendor abc1-def"))
      .toBe("Vendor abc1-def")
    expect(canonicalArenaModelLabel("Vendor ab-c.d")).toBe("Vendor ab-c.d")
    expect(arenaLabelMatches("Anthropic claude-fixture-1",
      "claude-fixture-1")).toBe(true)
    expect(arenaLabelMatches("Max Router", "Max")).toBe(false)
  })
  test("huge separator-run names fail closed fast, never hang", () => {
    const huge = `a${"-".repeat(200_000)}!`
    const started = Date.now()
    expect(canonicalArenaModelLabel(huge)).toBeNull()
    expect(arenaLabelMatches(huge, "claude-fixture-1")).toBe(false)
    expect(arenaLabelMatches("claude-fixture-1", huge)).toBe(false)
    // Within the length bound, the scan itself is linear.
    const run = `a${"-".repeat(1_000)}!`
    expect(canonicalArenaModelLabel(run)).toBe(run)
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})

// Minimal fake DOM for running the real page-side arenaDom function.
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.childNodes = this.children
    this.parentElement = null
    this.ownText = text
    this.style = attrs.style ?? {}
    this.hidden = attrs.hidden === true
    this.value = ""
    this.isContentEditable = false
    this.clicks = 0
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
  }
  append(...kids) {
    for (const kid of kids) {
      kid.parentElement = this
      this.children.push(kid)
    }
    return this
  }
  getAttribute(name) { return this.attrs.get(name) ?? null }
  hasAttribute(name) { return this.attrs.has(name) }
  get innerText() {
    return this.ownText
      + this.children.map((kid) => kid.innerText).join(" ")
  }
  get textContent() { return this.innerText }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentElement)
      if (cur === this) return true
    return false
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentElement)
      if (selector === "label" && cur.tagName === "LABEL") return cur
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selector === "*"
          || child.tagName === selector.toUpperCase()) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  cloneNode(deep) {
    const copy = new El(this.tagName,
      { ...Object.fromEntries(this.attrs), style: { ...this.style },
        hidden: this.hidden }, this.ownText)
    copy.value = this.value
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
  }
  focus() {}
  scrollIntoView() {}
  click() { this.clicks++ }
  dispatchEvent() { return true }
  remove() {
    const parent = this.parentElement
    if (parent) {
      const at = parent.children.indexOf(this)
      if (at >= 0) parent.children.splice(at, 1)
    }
  }
  getBoundingClientRect() {
    return { width: 100, height: 20, left: 0, right: 100,
      top: 0, bottom: 20 }
  }
}

async function captureArenaDom() {
  let captured = null
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      captured = fn
      return { answers: [], answersAmbiguous: 0 }
    }
  }
  await createArenaCandidateDriver().snapshot(page)
  expect(typeof captured).toBe("function")
  return captured
}

async function withDom(body, fn) {
  const document = {
    body,
    querySelectorAll: (selector) =>
      body.querySelectorAll(selector === "body *" ? "*" : selector),
    querySelector: () => null,
    getElementById: () => null,
    elementFromPoint: () => body.children[0] ?? null
  }
  const saved = {}
  const globals = {
    document,
    location: { pathname: "/text", href: "https://arena.ai/text" },
    window: { innerWidth: 1200, innerHeight: 800 },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: el.style?.visibility ?? "visible",
      opacity: el.style?.opacity ?? "1",
      position: "static", overflow: "visible",
      overflowX: "visible", overflowY: el.style?.overflowY ?? "visible",
      pointerEvents: "auto"
    }),
    CSS: { escape: (value) => value },
    HTMLTextAreaElement: class {},
    HTMLInputElement: class {},
    InputEvent: class { constructor(type, init = {}) {
      this.type = type; this.data = init.data } },
    Event: class { constructor(type) { this.type = type } }
  }
  for (const [key, value] of Object.entries(globals)) {
    saved[key] = globalThis[key]
    globalThis[key] = value
  }
  try { return await fn() } finally {
    for (const key of Object.keys(globals)) globalThis[key] = saved[key]
  }
}

describe("H55-1 late mutating evaluate refuses stale", () => {
  test("Send click past its bound never clicks; fresh bound clicks", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const send = new El("button", { "aria-label": "Send message" }, "Send")
    // H65-8: Send also re-proves exactly one composer atomically,
    // so the fixture carries the real unique-composer surface.
    body.append(new El("textarea", { "aria-label": "Ask anything..." }),
      send)
    await withDom(body, () => {
      globalThis.document.elementFromPoint = () => send
      const stale = arenaDom({ action: "clickSend",
        arg: { __mutateDeadlineEpochMs: Date.now() - 1 } })
      expect(stale.ok).toBe(false)
      expect(stale.stale).toBe(true)
      expect(send.clicks).toBe(0)
      const fresh = arenaDom({ action: "clickSend",
        arg: { __mutateDeadlineEpochMs: Date.now() + 5_000 } })
      expect(fresh.ok).toBe(true)
      expect(send.clicks).toBe(1)
    })
  })
  test("composer fill past its bound never edits; fresh bound fills", async () => {
    const arenaDom = await captureArenaDom()
    const body = new El("body")
    const composer = new El("textarea",
      { "aria-label": "Ask anything..." })
    body.append(composer)
    await withDom(body, () => {
      const stale = arenaDom({ action: "fillComposer",
        arg: { text: "late prompt",
          __mutateDeadlineEpochMs: Date.now() - 1 } })
      expect(stale.ok).toBe(false)
      expect(stale.stale).toBe(true)
      expect(composer.value).toBe("")
      const fresh = arenaDom({ action: "fillComposer",
        arg: { text: "on-time prompt",
          __mutateDeadlineEpochMs: Date.now() + 5_000 } })
      expect(fresh.ok).toBe(true)
      expect(composer.value).toBe("on-time prompt")
    })
  })
  test("driver stamps a future mutation deadline on mutating evaluates", async () => {
    const seen = []
    const page = {
      isClosed: () => false,
      url: () => "https://arena.ai/text",
      keyboard: { press: async () => {} },
      evaluate: async (_fn, arg) => {
        if (!arg || typeof arg !== "object" || !arg.action) return false
        seen.push(arg)
        if (arg.action === "snapshot")
          return { answers: [], answersAmbiguous: 0, picker: null,
            modeOptions: [], modalityOptions: [],
            // H65-8: mutating entry requires exactly one composer.
            composer: { count: 1, value: "", attachmentCount: 0 } }
        return { ok: true, count: 1, scrollable: false,
          scrollerDetected: false, atBottom: false, moved: false }
      }
    }
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => page })
    await driver.scrollPicker()
    const scroll = seen.find((entry) => entry.action === "scrollPicker")
    expect(Number.isFinite(scroll.arg.__mutateDeadlineEpochMs)).toBe(true)
    expect(scroll.arg.__mutateDeadlineEpochMs).toBeGreaterThan(Date.now())
    const snap = seen.find((entry) => entry.action === "snapshot")
    expect(snap.arg.__mutateDeadlineEpochMs).toBeUndefined()
  })
})

describe("H55-7 ambiguous Like scopes fail closed", () => {
  const trio = () => ["Like", "Dislike", "Copy"].map((name) =>
    new El("button", { "aria-label": name }, name))
  const domPage = (body) => ({
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (fn, arg) =>
      arg && typeof arg === "object" && arg.action ? fn(arg) : false
  })
  test("two answers sharing one scope: exact answer-count refusal", async () => {
    const body = new El("body")
    const shared = new El("div")
    shared.append(new El("p", {}, "first answer"), ...trio(),
      new El("p", {}, "second answer"), ...trio())
    body.append(shared)
    const error = await withDom(body, () =>
      rejects(createArenaCandidateDriver().snapshot(domPage(body))))
    expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error.innerStage).toBe("answer-count")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toContain("nothing was dispatched")
  })
  test("Like without a proven trio is not silently dropped", async () => {
    const body = new El("body")
    const orphan = new El("div")
    orphan.append(new El("p", {}, "maybe an answer"),
      new El("button", { "aria-label": "Like" }, "Like"))
    body.append(orphan)
    const error = await withDom(body, () =>
      rejects(createArenaCandidateDriver().snapshot(domPage(body))))
    expect(error.innerStage).toBe("answer-count")
  })
  test("proven unique trios still count exactly", async () => {
    const body = new El("body")
    for (const text of ["first answer", "second answer"]) {
      const answer = new El("div")
      answer.append(new El("p", {}, text), ...trio())
      body.append(answer)
    }
    const snap = await withDom(body, () =>
      createArenaCandidateDriver().snapshot(domPage(body)))
    expect(snap.answers.length).toBe(2)
    expect(snap.answersAmbiguous).toBe(0)
  })
})

// Canned-snapshot fake for discovery + dialog cleanup (H55-3).
function discoveryPage({ gate = null, pressHangs = false } = {}) {
  const state = { pickerOpen: false, escapes: 0 }
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: "Ask anything", editable: true,
      value: "" },
    send: { count: 0, enabled: false },
    newChat: { count: 1, kind: "button" },
    answers: [], answersAmbiguous: 0, generatingText: false,
    stop: { count: 0, enabled: false },
    termsDialog: gate === "terms" && state.pickerOpen,
    loginCount: gate === "login" && state.pickerOpen ? 1 : 0,
    errorCount: 0, errorTexts: [], quotaGate: null, mentions: [],
    battleMode: false,
    picker: state.pickerOpen ? {
      dialogCount: 1, searchCount: 1, searchValue: "",
      filters: [{ name: "Text", count: 1, pressed: true,
        disabled: false }],
      rows: [{ rawName: "model-a-1", selected: true, disabled: false,
        setSize: null }],
      noModelsFound: false,
      scroll: { scrollable: false, atBottom: true, scrollTop: 0,
        scrollerDetected: true }
    } : null,
    modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {
      state.escapes++
      if (pressHangs) return new Promise(() => {})
      state.pickerOpen = false
    } },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action)
        return gate === "challenge" && state.pickerOpen
      if (arg.action === "snapshot") return snapshot()
      if (arg.action === "clickModelTrigger") {
        state.pickerOpen = true
        return { ok: true, count: 1 }
      }
      return { ok: false, count: 0 }
    }
  }
  return { page, state }
}
const discover = (page) => createArenaCandidateDriver()
  .discoverCatalogue(page, { mode: "Chat", modality: "Text" })

describe("H55-3 Escape never crosses a gate and is bounded", () => {
  test("healthy cleanup still closes the picker with Escape", async () => {
    const { page, state } = discoveryPage()
    const models = await discover(page)
    expect(models.size).toBe(1)
    expect(state.escapes).toBe(1)
    expect(state.pickerOpen).toBe(false)
  })
  for (const [gate, code, innerStage] of [
    ["terms", "ARENA_TERMS_HUMAN_CHOICE_REQUIRED", "gate-terms"],
    ["login", "BROWSER_LOGIN_REQUIRED", "gate-login"],
    ["challenge", "BROWSER_CAPTCHA_REQUIRED", "gate-challenge"]
  ]) {
    test(`${gate} gate beside open picker: zero Escape, exact refusal`,
      async () => {
        const { page, state } = discoveryPage({ gate })
        const error = await rejects(discover(page))
        expect(error.code).toBe(code)
        expect(error.innerStage).toBe(innerStage)
        expect(error.notDispatched).toBe(true)
        expect(state.escapes).toBe(0)
      })
  }
  test("hung Escape press is bounded with exact stage", async () => {
    const { page, state } = discoveryPage({ pressHangs: true })
    const started = Date.now()
    const error = await rejects(discover(page))
    expect(error.code).toBe("BROWSER_UI_TIMEOUT")
    expect(error.innerStage).toBe("arena-picker-close")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toContain("close the picker/dialog manually")
    expect(state.escapes).toBe(1)
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})
