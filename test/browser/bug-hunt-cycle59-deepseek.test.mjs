// Bug hunt cycle 59 (fixer DEEPSEEK lane): H58-1 post-abort /
// post-notDispatched mutation lands (fill, control click, fresh
// home-navigation fallback), H58-7 foreign named Send wins the
// send proof, H58-4 foreign composer attachment unseen, H58-9
// DeepSeek answer extraction (hidden text, glued table cells,
// lost PRE indent, dropped Copy/Edit lines, lost link target).
// Synthetic fake surfaces / fake DOM only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { sendDeepSeekChat, freshDeepSeekChat, discoverDeepSeekModels,
  selectDeepSeekMode, inspectDeepSeekTurnState,
  observeDeepSeekSurface, DEEPSEEK_ORIGIN }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
const rectAt = (centerX, centerY) => ({ x: centerX - 16, y: centerY - 16,
  width: 32, height: 32, left: centerX - 16, right: centerX + 16,
  top: centerY - 16, bottom: centerY + 16, centerX, centerY })
const OK_HIT = { ok: true, reason: null }
const PROMPT = "hello deepseek cycle59"

function baseScan(overrides = {}) {
  return {
    origin: DEEPSEEK_ORIGIN, pathname: "/",
    composerCount: 1, composerRect: RECT, composerValue: "",
    composerEditable: true, composerAttachments: 0,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT, hit: OK_HIT },
    search: { count: 1, style: BLUE, rect: RECT, hit: OK_HIT },
    unnamedButtons: [{ rect: rectAt(600, 16), animated: false },
      { rect: rectAt(650, 16), animated: false }],
    sendProof: { kind: "pair", count: 2, sendRect: rectAt(650, 16),
      hit: OK_HIT, reason: null },
    sendIcons: [{ nameKind: "unnamed", rect: rectAt(600, 16) },
      { nameKind: "unnamed", rect: rectAt(650, 16) }],
    newChatCount: 1, newChatRect: RECT, newChatHit: OK_HIT,
    readAloudCount: 0, usageCostCount: 0, answers: [],
    answerShapeAmbiguous: false, busy: false, animatedCount: 0,
    errorKind: null, challenge: false, termsOverlay: false,
    loginWall: false, freshHeading: true,
    composerKey: "c1", urlKey: "root", promptEcho: null,
    ...overrides
  }
}
function fakePage({ scan = baseScan(), clickImpl = null,
  fillImpl = null, gotoImpl = null } = {}) {
  const state = { clicks: 0, fills: 0, composerValue: "",
    navigations: 0 }
  const page = {
    url: () => "https://chat.deepseek.com/",
    evaluate: async () => (typeof scan === "function" ? scan(state) : scan),
    mouse: { click: async () => {
      state.clicks++
      if (clickImpl) return clickImpl(state)
    } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => {
          state.fills++
          if (fillImpl) return fillImpl(state, text)
          state.composerValue = text
        },
        inputValue: async () => state.composerValue
      }
      return locator
    },
    goto: async () => {
      if (gotoImpl) return gotoImpl(state)
      state.navigations++
      return { status: () => 200 }
    },
    mainFrame: () => null,
    on: () => {}, off: () => {}
  }
  return { page, state }
}
const send = (page, extra = {}) => sendDeepSeekChat(
  page, siteById("deepseek"),
  { prompt: PROMPT, timeoutMs: 20_000, expectedAnswers: 0, ...extra })
const liveScan = (state) => baseScan({
  composerValue: state.composerValue,
  promptEcho: { exact: 0, body: 0, truncated: false } })

describe("H58-1 bound loss on a mutating step is mutation-unknown", () => {
  test("abort during fill: uncertain, never not-dispatched, late fill is the named risk", async () => {
    const controller = new AbortController()
    const { page, state } = fakePage({ scan: liveScan,
      fillImpl: async (st, text) => {
        await sleep(200)
        st.composerValue = text
      } })
    const pending = send(page, { signal: controller.signal })
    await sleep(50)
    controller.abort()
    const error = await rejects(pending)
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("composer-fill")
    expect(error.mutationUnknown).toBe(true)
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/)
    expect(state.clicks).toBe(0)
    // The fill really does land after the error: exactly why
    // the verdict must not claim nothing mutated.
    await sleep(250)
    expect(state.composerValue).toBe(PROMPT)
  })

  test("deadline during fill: uncertain mutation-unknown", async () => {
    const { page, state } = fakePage({ scan: liveScan,
      fillImpl: async (st, text) => {
        await sleep(400)
        st.composerValue = text
      } })
    const error = await rejects(send(page, { timeoutMs: 150 }))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("composer-fill")
    expect(error.mutationUnknown).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(state.clicks).toBe(0)
  })

  test("settled fill rejection keeps the proven not-dispatched verdict", async () => {
    const { page, state } = fakePage({ scan: liveScan,
      fillImpl: async () => { throw new Error("detached") } })
    const error = await rejects(send(page))
    expect(error.innerStage).toBe("composer-fill")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("abort during toggle click: uncertain control-click", async () => {
    const controller = new AbortController()
    const { page, state } = fakePage({
      clickImpl: async () => { await sleep(200) } })
    const pending = selectDeepSeekMode(page,
      { value: "deepseek-chat:search-off+deepthink-on" },
      { signal: controller.signal })
    await sleep(50)
    controller.abort()
    const error = await rejects(pending)
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("deepseek-control-click")
    expect(error.mutationUnknown).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not retry blindly/)
    expect(state.clicks).toBe(1)
  })

  test("control click past its cap: uncertain, not a clean timeout", async () => {
    const { page } = fakePage({
      clickImpl: async () => { await sleep(300) } })
    const error = await rejects(selectDeepSeekMode(page,
      { value: "deepseek-chat:search-off+deepthink-on" },
      { controlClickCapMs: 80 }))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("deepseek-control-click")
    expect(error.mutationUnknown).toBe(true)
    expect(error.notDispatched).toBe(false)
  })

  test("abort during fresh home-navigation fallback: uncertain", async () => {
    const controller = new AbortController()
    const { page, state } = fakePage({
      scan: baseScan({ newChatRect: null, newChatCount: 0,
        pathname: "/a/chat/one", freshHeading: false }),
      gotoImpl: async (st) => {
        await sleep(250)
        st.navigations++
        return { status: () => 200 }
      } })
    const pending = freshDeepSeekChat(page, siteById("deepseek"),
      { signal: controller.signal, settleTimeoutMs: 2_000 })
    await sleep(60)
    controller.abort()
    const error = await rejects(pending)
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("new-chat-settle")
    expect(error.mutationUnknown).toBe(true)
    expect(error.notDispatched).toBe(false)
    await sleep(300)
    expect(state.navigations).toBe(1)
  })
})

describe("H58-4 foreign composer attachment refused, never sent/destroyed", () => {
  const attached = () => baseScan({ composerAttachments: 1 })

  test("send refuses before fill, zero fills/clicks", async () => {
    const { page, state } = fakePage({ scan: attached() })
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_COMPOSER_NOT_EMPTY")
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/attachment manually/)
    expect(state.fills).toBe(0)
    expect(state.clicks).toBe(0)
  })

  test("fresh chat refuses, zero clicks/navigations", async () => {
    const { page, state } = fakePage({ scan: attached() })
    const error = await rejects(
      freshDeepSeekChat(page, siteById("deepseek")))
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
    expect(state.navigations).toBe(0)
  })

  test("attachment appearing after fill refuses before Send click", async () => {
    const { page, state } = fakePage({
      scan: (st) => baseScan({
        composerValue: st.composerValue,
        composerAttachments: st.fills ? 1 : 0,
        promptEcho: { exact: 0, body: 0, truncated: false } }) })
    const error = await rejects(send(page))
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(state.clicks).toBe(0)
  })

  test("read-only discovery still lists; inspect reports the count", async () => {
    const { page } = fakePage({ scan: attached() })
    expect((await discoverDeepSeekModels(page)).size).toBe(4)
    const inspected = await inspectDeepSeekTurnState(page)
    expect(inspected.composerAttachments).toBe(1)
  })
})

describe("H58-7 foreign named Send cannot win the proof (host re-proof)", () => {
  test("named Send left of the unnamed pair: refused deepseek-send-row", async () => {
    const { page, state } = fakePage({ scan: baseScan({
      sendProof: { kind: "named", count: 3, sendRect: rectAt(550, 16),
        hit: OK_HIT, reason: null },
      sendIcons: [{ nameKind: "send", rect: rectAt(550, 16) },
        { nameKind: "unnamed", rect: rectAt(600, 16) },
        { nameKind: "unnamed", rect: rectAt(650, 16) }] }) })
    const error = await rejects(send(page))
    expect(error.innerStage).toBe("deepseek-send-row")
    expect(error.notDispatched).toBe(true)
    expect(state.fills).toBe(0)
    expect(state.clicks).toBe(0)
  })

  test("sole named Send with no row mate: refused deepseek-send-single", async () => {
    const { page } = fakePage({ scan: baseScan({
      sendProof: { kind: "named", count: 1, sendRect: rectAt(650, 16),
        hit: OK_HIT, reason: null },
      sendIcons: [{ nameKind: "send", rect: rectAt(650, 16) }] }) })
    const error = await rejects(discoverDeepSeekModels(page))
    expect(error.innerStage).toBe("deepseek-send-single")
    expect(error.notDispatched).toBe(true)
  })

  test("rightmost row-aligned named Send still proves", async () => {
    const { page } = fakePage({ scan: baseScan({
      sendProof: { kind: "named", count: 2, sendRect: rectAt(650, 16),
        hit: OK_HIT, reason: null },
      sendIcons: [{ nameKind: "other", rect: rectAt(600, 16) },
        { nameKind: "send", rect: rectAt(650, 16) }] }) })
    expect((await discoverDeepSeekModels(page)).size).toBe(4)
  })
})

// ---- Minimal fake DOM executing the real in-page scan ----
class El {
  constructor(tag, { attrs = {}, rect = null, color = null,
    cursor = null } = {}) {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.childNodes = []
    this.parentElement = null
    this._rect = rect ?? { left: 0, top: 0, width: 100, height: 20 }
    this._color = color
    this._cursor = cursor
    this.value = ""
    this.files = []
    this.disabled = false
    this.readOnly = false
  }
  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1)
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join("")
  }
  set textContent(value) {
    this.childNodes = [{ nodeType: 3, textContent: String(value),
      parentElement: this }]
  }
  append(...nodes) {
    for (const node of nodes) {
      const child = typeof node === "string"
        ? { nodeType: 3, textContent: node, parentElement: this }
        : node
      child.parentElement = this
      this.childNodes.push(child)
    }
    return this
  }
  getAttribute(name) { return this.attrs.get(name) ?? null }
  hasAttribute(name) { return this.attrs.has(name) }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  getBoundingClientRect() {
    const { left, top, width, height } = this._rect
    return { x: left, y: top, left, top, width, height,
      right: left + width, bottom: top + height }
  }
  contains(other) {
    for (let node = other; node; node = node.parentElement)
      if (node === this) return true
    return false
  }
  remove() {
    if (!this.parentElement) return
    this.parentElement.childNodes =
      this.parentElement.childNodes.filter((node) => node !== this)
    this.parentElement = null
  }
  cloneNode(deep) {
    const copy = new El(this.tagName, {
      attrs: Object.fromEntries(this.attrs), rect: this._rect,
      color: this._color, cursor: this._cursor })
    copy.value = this.value
    if (deep) for (const child of this.childNodes)
      copy.append(child.nodeType === 3 ? child.textContent
        : child.cloneNode(true))
    return copy
  }
  matchesOne(part) {
    const trimmed = part.trim()
    if (trimmed === "*") return true
    const brackets = [...trimmed.matchAll(
      /\[([\w-]+)(?:([*~|^$]?=)'([^']*)')?\]/g)]
    const head = trimmed.replace(/\[[^\]]*\]/g, "")
    const [tag, ...classes] = head.split(".")
    if (tag && this.tagName !== tag.toUpperCase()) return false
    const own = (this.getAttribute("class") || "").split(/\s+/)
    if (!classes.every((name) => own.includes(name))) return false
    return brackets.every(([, name, op, value]) => {
      const actual = this.getAttribute(name)
      if (actual === null) return false
      if (!op) return true
      if (op === "=") return actual === value
      if (op === "*=") return actual.includes(value)
      return false
    })
  }
  querySelectorAll(selector) {
    const parts = selector.split(",")
    const found = []
    const visit = (node) => {
      for (const child of node.children) {
        if (parts.some((part) => child.matchesOne(part)))
          found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
}
const el = (tag, opts, ...children) => new El(tag, opts).append(...children)
const R = (left, top, width = 32, height = 32) =>
  ({ left, top, width, height })

function scanPage(build) {
  const root = el("body", { rect: R(0, 0, 1400, 900) })
  const composer = el("textarea",
    { attrs: { placeholder: "Message DeepSeek" },
      rect: R(400, 600, 600, 60) })
  const deepThink = el("div",
    { rect: R(420, 670, 110, 32), cursor: "pointer",
      color: "rgb(30, 30, 30)" }, "DeepThink")
  const search = el("div",
    { rect: R(545, 670, 80, 32), cursor: "pointer",
      color: "rgb(20, 90, 220)" }, "Search")
  const newChat = el("div",
    { rect: R(20, 100, 120, 32), cursor: "pointer" }, "New chat")
  const heading = el("h1", { rect: R(500, 200, 400, 40) },
    "Hello, let's start chatting")
  const attach = el("button", { rect: R(904, 670) })
  const sendBtn = el("button", { rect: R(944, 670) })
  root.append(heading, newChat, composer, deepThink, search,
    attach, sendBtn)
  const parts = { root, composer, attach, sendBtn }
  build?.(parts)
  const documentStub = {
    querySelectorAll: (selector) => root.querySelectorAll(selector),
    elementFromPoint: (x, y) => {
      let best = null, bestArea = Infinity
      const visit = (node) => {
        for (const child of node.children) {
          const rect = child.getBoundingClientRect()
          if (x >= rect.left && x <= rect.right
              && y >= rect.top && y <= rect.bottom
              && rect.width * rect.height < bestArea) {
            best = child
            bestArea = rect.width * rect.height
          }
          visit(child)
        }
      }
      visit(root)
      return best
    }
  }
  return {
    page: {
      url: () => "https://chat.deepseek.com/",
      evaluate: async (fn, arg) => {
        const saved = { document: globalThis.document,
          window: globalThis.window, location: globalThis.location,
          getComputedStyle: globalThis.getComputedStyle }
        globalThis.document = documentStub
        globalThis.window = { innerWidth: 1400, innerHeight: 900 }
        globalThis.location = { origin: DEEPSEEK_ORIGIN,
          pathname: "/", href: "https://chat.deepseek.com/" }
        globalThis.getComputedStyle = (node) => ({
          display: "block", visibility: "visible", opacity: "1",
          pointerEvents: "auto", animationName: "none",
          position: "static",
          cursor: node._cursor
            ?? (node.tagName === "BUTTON" ? "pointer" : "default"),
          color: node._color ?? "rgb(30, 30, 30)",
          backgroundColor: "rgb(240, 240, 240)",
          borderColor: "rgb(210, 210, 210)",
          borderTopColor: "rgb(210, 210, 210)",
          outlineColor: "rgb(210, 210, 210)", boxShadow: "none",
          fill: "none", stroke: "none" })
        try { return fn(arg) } finally {
          Object.assign(globalThis, saved)
        }
      }
    },
    parts
  }
}

describe("in-page scan: H58-7 / H58-4 / H58-9", () => {
  test("clean row proves pair send, zero attachments", async () => {
    const { page } = scanPage()
    const scan = await observeDeepSeekSurface(page)
    expect(scan.sendProof.kind).toBe("pair")
    expect(scan.composerAttachments).toBe(0)
    expect(scan.sendIcons.map((icon) => icon.nameKind))
      .toEqual(["unnamed", "unnamed"])
  })

  test("foreign named Send left of the pair fails the proof", async () => {
    const { page } = scanPage(({ root }) => {
      root.append(el("button",
        { attrs: { "aria-label": "Send" }, rect: R(864, 670) }))
    })
    const scan = await observeDeepSeekSurface(page)
    expect(scan.sendProof.sendRect).toBeNull()
    expect(scan.sendProof.reason).toBe("deepseek-send-row")
  })

  test("rightmost named Send with row mate proves named", async () => {
    const { page } = scanPage(({ sendBtn }) => {
      sendBtn.setAttribute("aria-label", "Send message")
    })
    const scan = await observeDeepSeekSurface(page)
    expect(scan.sendProof.kind).toBe("named")
    expect(scan.sendProof.sendRect.centerX).toBe(960)
  })

  test("staged attachment chip counts once, file input counts", async () => {
    const chip = scanPage(({ root }) => {
      root.append(el("div",
        { attrs: { class: "attach-chip" }, rect: R(420, 540, 180, 48) },
        el("img", { rect: R(428, 548, 32, 32) }),
        el("button",
          { attrs: { "aria-label": "Remove attachment" },
            rect: R(560, 548, 24, 24) })))
    })
    expect((await observeDeepSeekSurface(chip.page))
      .composerAttachments).toBe(1)
    const file = scanPage(({ root }) => {
      const input = el("input",
        { attrs: { type: "file" }, rect: R(0, 0, 1, 1) })
      input.files = [{ name: "secret.pdf" }]
      root.append(input)
    })
    expect((await observeDeepSeekSurface(file.page))
      .composerAttachments).toBe(1)
  })

  test("extraction: hidden dropped, cells separated, PRE indent, Copy/Edit kept, link target kept", async () => {
    const { page } = scanPage(({ root }) => {
      const body = el("div", { rect: R(400, 100, 600, 400) },
        el("p", { rect: R(400, 100, 600, 20) },
          "Visible ",
          el("span", { attrs: { style: "display:none" },
            rect: R(500, 100, 100, 20) }, "HIDDEN-TEXT"),
          el("span", { attrs: { class: "sr-only" },
            rect: R(500, 100, 100, 20) }, "SR-TEXT"),
          "end"),
        el("table", { rect: R(400, 140, 600, 40) },
          el("tr", { rect: R(400, 140, 600, 20) },
            el("td", { rect: R(400, 140, 200, 20) }, "alpha"),
            el("td", { rect: R(600, 140, 200, 20) }, "beta"))),
        el("pre", { rect: R(400, 200, 600, 60) },
          "def f():\n    return 1\n        deep"),
        el("p", { rect: R(400, 280, 600, 20) }, "Copy"),
        el("p", { rect: R(400, 300, 600, 20) }, "Edit"),
        el("p", { rect: R(400, 320, 600, 20) },
          el("a", { attrs: { href: "https://example.com/doc" },
            rect: R(400, 320, 100, 20) }, "the doc")))
      const actions = el("div", { rect: R(400, 500, 600, 32) },
        el("button", { rect: R(400, 500, 100, 32) }, "Read aloud"),
        el("button", { rect: R(520, 500, 140, 32) },
          "Usage cost 0.01"))
      root.append(el("div", { rect: R(400, 100, 600, 440) },
        body, actions))
    })
    const scan = await observeDeepSeekSurface(page)
    expect(scan.answerShapeAmbiguous).toBe(false)
    expect(scan.answers).toHaveLength(1)
    const answer = scan.answers[0]
    expect(answer).toContain("Visible end")
    expect(answer).not.toContain("HIDDEN-TEXT")
    expect(answer).not.toContain("SR-TEXT")
    expect(answer).toContain("alpha | beta")
    expect(answer).toContain("def f():\n    return 1\n        deep")
    expect(answer).toContain("\nCopy\n")
    expect(answer).toContain("\nEdit\n")
    expect(answer).toContain("the doc (https://example.com/doc)")
    expect(answer).not.toContain("Read aloud")
    expect(answer).not.toContain("Usage cost")
  })
})
