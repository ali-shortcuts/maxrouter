// Bug hunt cycle 59 Arena regressions (H58-5, H58-9 arena part,
// H58-4 arena part):
// H58-5: Arena mutating entries (selectExact, discoverCatalogue,
// activateSection, scrollPicker, observe dialog mutation, sendTurn
// section switch) had no busy/draft guard, and freshChat switched
// section before its busy wait — a live generation or a foreign
// draft could be disturbed/destroyed. Every mutating entry now
// refuses busy (conversation-busy) or foreign draft
// (composer-draft) before any click, and freshChat waits for busy
// before switching section or clicking New Chat.
// H58-4 (arena part): no driver saw a foreign composer attachment,
// so it could be sent with the prompt or destroyed by New Chat /
// section switch. The snapshot now detects attachment signals
// (remove-attachment control, file input holding files, filename
// chip, blob image preview in the composer cluster; counts/kinds
// only, never the filename) and every mutating entry refuses
// composer-attachment, leaving it untouched; the fill evaluate
// re-proves atomically.
// H58-9 (arena part): answer extraction glued table cells, trimmed
// PRE indentation/blank lines, dropped link hrefs and image alt
// text, and stripped every button's text (content buttons too).
// Cells are separated, PRE is verbatim, http(s) hrefs and alt text
// are kept, only exact action-bar buttons are stripped, and plain
// "Copy"/"Edit" answer lines survive.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { createArenaSwitcherFixtureDom, decideArenaSectionSwitch,
  validateArenaObservation }
  from "../../src/browser/arena-switcher.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

function arenaPage({ generating = false, draft = "",
  attachmentCount = 0, modality = "Text",
  clearBusyAfterSnapshots = Infinity } = {}) {
  const state = { composerValue: draft, generating, snapshots: 0,
    mutations: [], fills: 0, sends: 0 }
  const snapshot = () => {
    state.snapshots++
    if (state.snapshots > clearBusyAfterSnapshots)
      state.generating = false
    return {
      path: "/text",
      mode: { count: 1, current: "Chat" },
      modality: { count: 1, current: modality },
      modelTrigger: { count: 1 },
      composer: { count: 1, name: "Ask anything...", editable: true,
        value: state.composerValue, attachmentCount,
        attachmentKinds: attachmentCount ? ["remove-control"] : [] },
      send: { count: state.composerValue ? 1 : 0,
        enabled: Boolean(state.composerValue) },
      newChat: { count: 1, kind: "button" },
      answers: [], answersAmbiguous: 0,
      generatingText: state.generating,
      stop: { count: state.generating ? 1 : 0,
        enabled: state.generating },
      termsDialog: false, loginCount: 0,
      errorCount: 0, errorTexts: [],
      composerKey: "composer-1", urlKey: "url-1",
      promptEcho: { exact: 0, body: 0 },
      quotaGate: null, mentions: [], battleMode: false,
      picker: null, modeOptions: [], modalityOptions: []
    }
  }
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {
      state.mutations.push({ action: "Escape",
        busy: state.generating }) } },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      if (arg.action === "snapshot") return snapshot()
      state.mutations.push({ action: arg.action,
        busy: state.generating })
      if (arg.action === "fillComposer") {
        state.fills++
        state.composerValue = arg.arg.text
      }
      if (arg.action === "clickSend") state.sends++
      return { ok: true, count: 1 }
    }
  }
  return { page, state }
}

const expectBusy = (error) => {
  expect(error.code).toBe("BROWSER_CONVERSATION_BUSY")
  expect(error.innerStage).toBe("conversation-busy")
  expect(error.notDispatched).toBe(true)
  expect(error.nextStep).toMatch(/wait/i)
}
const expectDraft = (error) => {
  expect(error.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(error.innerStage).toBe("composer-draft")
  expect(error.notDispatched).toBe(true)
  expect(error.nextStep).toMatch(/draft/i)
}
const expectAttachment = (error) => {
  expect(error.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
  expect(error.innerStage).toBe("composer-attachment")
  expect(error.notDispatched).toBe(true)
  expect(error.nextStep).toMatch(/attachment/i)
  expect(error.message).not.toMatch(/report\.pdf/)
}

describe("H58-5 Arena mutating entries refuse busy/draft first", () => {
  test("selectExact busy and draft: zero clicks", async () => {
    let fixture = arenaPage({ generating: true })
    expectBusy(await rejects(createArenaCandidateDriver()
      .selectExact(fixture.page, "claude-fixture-1", "text")))
    expect(fixture.state.mutations).toEqual([])
    fixture = arenaPage({ draft: "my own unsent draft" })
    expectDraft(await rejects(createArenaCandidateDriver()
      .selectExact(fixture.page, "claude-fixture-1", "text")))
    expect(fixture.state.mutations).toEqual([])
    expect(fixture.state.composerValue).toBe("my own unsent draft")
  })

  test("discoverCatalogue busy/draft: no section switch click", async () => {
    let fixture = arenaPage({ generating: true, modality: "Code" })
    expectBusy(await rejects(createArenaCandidateDriver()
      .discoverCatalogue(fixture.page,
        { mode: "Chat", modality: "Text" })))
    expect(fixture.state.mutations).toEqual([])
    fixture = arenaPage({ draft: "keep me", modality: "Code" })
    expectDraft(await rejects(createArenaCandidateDriver()
      .discoverCatalogue(fixture.page,
        { mode: "Chat", modality: "Text" })))
    expect(fixture.state.mutations).toEqual([])
  })

  test("activateSection busy/draft: zero clicks", async () => {
    let fixture = arenaPage({ generating: true })
    const busyDriver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    expectBusy(await rejects(busyDriver.activateSection("code")))
    expect(fixture.state.mutations).toEqual([])
    fixture = arenaPage({ draft: "keep me" })
    const draftDriver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    expectDraft(await rejects(draftDriver.activateSection("code")))
    expect(fixture.state.mutations).toEqual([])
  })

  test("scrollPicker busy: refused before scrolling", async () => {
    const fixture = arenaPage({ generating: true })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    expectBusy(await rejects(driver.scrollPicker()))
    expect(fixture.state.mutations).toEqual([])
  })

  test("observe with a foreign draft opens no dialog", async () => {
    const fixture = arenaPage({ draft: "keep me" })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    const observed = await driver.observe()
    expect(observed.draftPresent).toBe(true)
    expect(fixture.state.mutations).toEqual([])
  })

  test("freshChat waits out busy before any section/New Chat click", async () => {
    const fixture = arenaPage({ generating: true, modality: "Code",
      clearBusyAfterSnapshots: 2 })
    // Section switch may proceed once idle; the fake surface
    // never settles the modality, so it ends in a settle stage —
    // what matters is no mutation landed while busy.
    const error = await rejects(createArenaCandidateDriver()
      .freshChat(fixture.page, "text", { settleTimeoutMs: 600 }))
    expect(["arena-modality-settle", "new-chat-settle"])
      .toContain(error.innerStage)
    expect(fixture.state.mutations.length).toBeGreaterThan(0)
    expect(fixture.state.mutations.every((m) => !m.busy)).toBe(true)
  })

  test("freshChat foreign draft: refused, draft untouched", async () => {
    const fixture = arenaPage({ draft: "keep me", modality: "Code" })
    expectDraft(await rejects(createArenaCandidateDriver()
      .freshChat(fixture.page, "text")))
    expect(fixture.state.mutations).toEqual([])
    expect(fixture.state.composerValue).toBe("keep me")
  })

  test("sendTurn busy: no section switch, fill or send", async () => {
    const fixture = arenaPage({ generating: true, modality: "Code" })
    expectBusy(await rejects(createArenaCandidateDriver()
      .sendTurn(fixture.page, { prompt: "cycle59 prompt",
        expectedAnswers: 0, section: "text", timeoutMs: 15_000 })))
    expect(fixture.state.mutations).toEqual([])
    expect(fixture.state.fills).toBe(0)
    expect(fixture.state.sends).toBe(0)
  })

  test("sendTurn foreign draft: refused before section switch", async () => {
    const fixture = arenaPage({ draft: "keep me", modality: "Code" })
    expectDraft(await rejects(createArenaCandidateDriver()
      .sendTurn(fixture.page, { prompt: "cycle59 prompt",
        expectedAnswers: 0, section: "text", timeoutMs: 15_000 })))
    expect(fixture.state.mutations).toEqual([])
    expect(fixture.state.composerValue).toBe("keep me")
  })
})

describe("H58-4 Arena foreign composer attachment refused", () => {
  test("every mutating entry refuses attachment untouched", async () => {
    let fixture = arenaPage({ attachmentCount: 1, modality: "Code" })
    expectAttachment(await rejects(createArenaCandidateDriver()
      .selectExact(fixture.page, "claude-fixture-1", "text")))
    expect(fixture.state.mutations).toEqual([])

    fixture = arenaPage({ attachmentCount: 1, modality: "Code" })
    expectAttachment(await rejects(createArenaCandidateDriver()
      .discoverCatalogue(fixture.page,
        { mode: "Chat", modality: "Text" })))
    expect(fixture.state.mutations).toEqual([])

    fixture = arenaPage({ attachmentCount: 1 })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    expectAttachment(await rejects(driver.activateSection("code")))
    expect(fixture.state.mutations).toEqual([])

    fixture = arenaPage({ attachmentCount: 1, modality: "Code" })
    expectAttachment(await rejects(createArenaCandidateDriver()
      .freshChat(fixture.page, "text")))
    expect(fixture.state.mutations).toEqual([])

    fixture = arenaPage({ attachmentCount: 1, modality: "Code" })
    expectAttachment(await rejects(createArenaCandidateDriver()
      .sendTurn(fixture.page, { prompt: "cycle59 prompt",
        expectedAnswers: 0, section: "text", timeoutMs: 15_000 })))
    expect(fixture.state.mutations).toEqual([])
    expect(fixture.state.fills).toBe(0)
    expect(fixture.state.sends).toBe(0)
  })

  test("observe with an attachment opens no dialog", async () => {
    const fixture = arenaPage({ attachmentCount: 1 })
    const driver = createArenaCandidateDriver(
      { resolvePage: async () => fixture.page })
    const observed = await driver.observe()
    expect(observed.attachmentPresent).toBe(true)
    expect(fixture.state.mutations).toEqual([])
  })
})

// ---- real in-page arenaDom against a minimal DOM shim ----
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.style = attrs.style ?? {}
    this.value = attrs.value ?? ""
    this.files = attrs.files ?? null
    this.disabled = false
    this.readOnly = false
    this.isContentEditable = false
    this.hidden = attrs.hidden === true
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
    this.ownText = text
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  hasAttribute(name) { return this.attrs.has(name) }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
    return this
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  get childNodes() {
    const nodes = []
    if (this.ownText)
      nodes.push({ nodeType: 3, textContent: this.ownText })
    return [...nodes, ...this.children]
  }
  get textContent() {
    return this.ownText
      + this.children.map((c) => c.textContent).join("")
  }
  set textContent(value) { this.ownText = String(value); this.children = [] }
  get innerText() { return this.textContent }
  contains(el) {
    for (let node = el; node; node = node.parentElement)
      if (node === this) return true
    return false
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement)
      if (selector === "label" && node.tagName === "LABEL") return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selector === "*" || child.tagName === selector.toUpperCase())
          found.push(child)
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
    copy.files = this.files
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
  }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { width: 100, height: 20, left: 0, right: 100,
      top: 0, bottom: 20 }
  }
}

async function domSnapshot(body) {
  const document = {
    body,
    querySelectorAll: (selector) =>
      body.querySelectorAll(selector === "body *" ? "*" : selector),
    querySelector: () => null,
    getElementById: () => null
  }
  const saved = { document: globalThis.document,
    location: globalThis.location,
    getComputedStyle: globalThis.getComputedStyle }
  globalThis.document = document
  globalThis.location = { pathname: "/text",
    href: "https://arena.ai/text" }
  globalThis.getComputedStyle = (el) => ({
    display: el.style?.display ?? "block",
    visibility: el.style?.visibility ?? "visible",
    opacity: el.style?.opacity ?? "1",
    position: "static", overflow: "visible",
    overflowX: "visible", overflowY: "visible",
    pointerEvents: "auto"
  })
  try {
    const page = {
      isClosed: () => false,
      url: () => "https://arena.ai/text",
      keyboard: { press: async () => {} },
      evaluate: async (fn, arg) =>
        arg && typeof arg === "object" && arg.action
          ? fn(arg) : false
    }
    return await createArenaCandidateDriver().snapshot(page)
  } finally {
    globalThis.document = saved.document
    globalThis.location = saved.location
    globalThis.getComputedStyle = saved.getComputedStyle
  }
}

const composerCluster = (...extra) => {
  const cluster = new El("div")
  cluster.append(...extra)
  cluster.append(new El("textarea",
    { placeholder: "Ask anything..." }))
  cluster.append(new El("button", { "aria-label": "Attach file" },
    "Attach file"))
  return cluster
}

describe("H58-4 Arena attachment detection in snapshot", () => {
  test("chip + remove control + file input detected, name withheld", async () => {
    const body = new El("body")
    const chip = new El("div", {}, "report.pdf")
    chip.append(new El("button",
      { "aria-label": "Remove attachment report.pdf" }, "×"))
    body.append(composerCluster(chip,
      new El("input", { type: "file", files: [{ name: "report.pdf" }] })))
    const snap = await domSnapshot(body)
    expect(snap.composer.attachmentCount).toBeGreaterThanOrEqual(1)
    expect(snap.composer.attachmentKinds).toContain("remove-control")
    expect(JSON.stringify(snap.composer)).not.toContain("report.pdf")
  })

  test("attach button alone and empty file input are not attachments", async () => {
    const body = new El("body")
    body.append(composerCluster(
      new El("input", { type: "file", files: [] })))
    const snap = await domSnapshot(body)
    expect(snap.composer.attachmentCount).toBe(0)
  })

  test("blob image preview in composer cluster detected", async () => {
    const body = new El("body")
    body.append(composerCluster(
      new El("img", { src: "blob:https://arena.ai/abc", alt: "photo" })))
    const snap = await domSnapshot(body)
    expect(snap.composer.attachmentCount).toBeGreaterThanOrEqual(1)
    expect(snap.composer.attachmentKinds).toContain("image-preview")
  })
})

describe("H58-9 Arena answer extraction", () => {
  test("table cells, PRE verbatim, href/alt kept, action buttons only stripped", async () => {
    const body = new El("body")
    const answer = new El("div")
    const table = new El("table")
    const head = new El("tr")
    head.append(new El("th", {}, "Name"), new El("th", {}, "Value"))
    const row = new El("tr")
    row.append(new El("td", {}, "alpha"), new El("td", {}, "42"))
    table.append(head, row)
    answer.append(table)
    answer.append(new El("pre", {},
      "def f():\n    return 1\n\n    # indented comment"))
    const para = new El("p", {}, "See ")
    para.append(new El("a", { href: "https://example.com/docs" },
      "the docs"))
    para.append(new El("span", {}, " and "))
    para.append(new El("img", { alt: "architecture diagram" }))
    answer.append(para)
    answer.append(new El("p", {}, "Copy"))
    answer.append(new El("p", {}, "Edit"))
    answer.append(new El("button", {}, "Submit the form"))
    answer.append(new El("div", { style: { visibility: "collapse" } },
      "collapsed secret"))
    for (const name of ["Like", "Dislike", "Copy"])
      answer.append(new El("button", { "aria-label": name }, name))
    body.append(answer)
    const snap = await domSnapshot(body)
    expect(snap.answers.length).toBe(1)
    const text = snap.answers[0].text
    expect(text).toContain("Name | Value")
    expect(text).toContain("alpha | 42")
    expect(text).toContain("def f():\n    return 1\n\n    # indented comment")
    expect(text).toContain("the docs (https://example.com/docs)")
    expect(text).toContain("architecture diagram")
    expect(text.split("\n")).toContain("Copy")
    expect(text.split("\n")).toContain("Edit")
    expect(text).toContain("Submit the form")
    expect(text).not.toContain("collapsed secret")
    // Exactly one standalone Copy line: the answer's own, not the
    // action-bar button's.
    expect(text.split("\n").filter((line) => line === "Copy").length)
      .toBe(1)
    expect(text).not.toContain("Like")
  })
})

describe("H58-4 switcher observation carries attachmentPresent", () => {
  test("attachment blocks section switch decision; field validates", async () => {
    const fixture = createArenaSwitcherFixtureDom()
    const base = await fixture.driver.observe()
    expect(base.attachmentPresent).toBe(false)
    expect(validateArenaObservation(base).attachmentPresent).toBe(false)
    const withAttachment = { ...base, attachmentPresent: true }
    expect(validateArenaObservation(withAttachment).attachmentPresent)
      .toBe(true)
    const decision = decideArenaSectionSwitch(
      { target: "code", observation: withAttachment })
    expect(decision.action).toBe("refuse")
    expect(decision.code).toBe("BROWSER_ARENA_SWITCH_NOT_BETWEEN_TURNS")
    expect(decision.reasons.join(" ")).toMatch(/attachment/)
  })
})
