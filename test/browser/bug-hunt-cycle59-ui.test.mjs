// Bug hunt cycle 59 regression (ui):
// H58-3 origin/model/account were checked only at operation start:
// an unchanged (abbreviated or switched) trigger label skipped the
// model proof, a same-origin account/thread switch before Send
// dispatched on the foreign surface, and discovery minted a
// catalogue after the tab left the site. Model, origin and the
// exact stamped composer element are now re-proved inside the
// dispatch gate; discovery re-proves origin/composer identity
// before minting; selectModel re-proves origin around its click.
// H58-6 freshChat destroyed a foreign draft: draft/attachment
// guard before click and navigation, exact expected drafts only.
// H58-4 foreign composer attachment was invisible: strong
// structural attachment signals refuse before fill/fresh/dispatch.
// H58-9 turn-pair extraction included hidden/action text, glued
// table cells, trimmed PRE indent and dropped link targets.
// H58-10 unbounded send/select reads ignored abort: bounded,
// abort-aware gate reads with exact innerStage/dispatch truth.
// Fixture only; no website traffic.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { boundedGateRead, detectComposerAttachment, discoverUIModels,
  freshChat, readTurnPairSnapshot, selectModel, sendChat,
  uniqueVisible } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const site = siteById("gemma")
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }

function mockPage({ attachment = false, triggerLabel = "",
  selectors = SELECTORS } = {}) {
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, fills: 0, newChatClicks: 0, navigations: 0,
    url: "https://gemmaai.online/chat", attachment }
  const makeNode = () => {
    const node = {
      isContentEditable: false, readOnly: false, parentElement: null,
      get innerText() { return state.composerValue },
      getBoundingClientRect: () => ({ left: 0, right: 400, top: 0,
        bottom: 50, width: 400, height: 50 }),
      getAttribute: () => null, matches: () => false,
      contains: () => false
    }
    Object.defineProperty(node, "value", {
      get: () => state.composerValue,
      set: (value) => { state.composerValue = value } })
    return node
  }
  state.node = makeNode()
  state.makeNode = makeNode
  globalThis.document = { activeElement: state.node,
    querySelectorAll: () => [] }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      first: () => locator, nth: () => locator,
      waitFor: async () => {},
      evaluate: async (fn, arg) => fn(state.node, arg),
      evaluateAll: async (fn) => fn([]), ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({
        innerText: async () => state.answers[index],
        locator: () => control({ count: async () => 1 }) }),
      evaluateAll: async (fn) =>
        fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => state.url,
    goto: async () => { state.navigations++; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.maxrouterUserTurn ? 0
      : arg && typeof arg === "object" && arg.maxrouterAttachment
        ? state.attachment
      : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
      : arg && typeof arg === "object" && arg.maxrouterPromptEcho
        ? { exact: state.sent ? 1 : 0, body: state.sent ? 1 : 0 }
      : arg && typeof arg === "object" && arg.token
        ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      : typeof arg === "string" && arg.includes("recaptcha") ? false
      : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === selectors.assistant) return answersLocator()
      if (selector === selectors.error || selector === selectors.busy)
        return control({ count: async () => 0,
          evaluateAll: async (fn) => fn([]) })
      if (selector === selectors.composer) return control({
        fill: async (text) => {
          state.fills++; state.composerValue = text
        } })
      if (selector === selectors.newChat) return control({
        click: async () => {
          state.newChatClicks++
          state.composerValue = ""; state.answers = []
        } })
      if (selectors.modelTrigger && selector === selectors.modelTrigger)
        return control({ innerText: async () => triggerLabel })
      if (selector === selectors.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) return
          state.sent++; state.answers.push("OK")
        } })
      return control()
    }
  }
  return { page, state }
}
const run = (page, state, extra = {}, selectors = SELECTORS) =>
  sendChat(page, site, selectors, {
    prompt: "hello turn", timeoutMs: 10_000,
    expectedDrafts: ["hello turn"],
    onSubmit: () => { state.submitted++ }, ...extra
  }).then((text) => ({ text }), (error) => ({ error }))

describe("H58-10 bounded abort-aware gate reads", () => {
  test("hanging read times out exact stage, notDispatched, nextStep", async () => {
    const error = await boundedGateRead("site-error-read",
      () => new Promise(() => {}), { timeoutMs: 50 })
      .then(() => null, (caught) => caught)
    expect(error?.message).toBe("BROWSER_UI_TIMEOUT: site-error-read")
    expect(error?.innerStage).toBe("site-error-read")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("nothing was dispatched")
  })
  test("abort during hanging read is exact not-dispatched abort", async () => {
    const controller = new AbortController()
    const pending = boundedGateRead("composer-readback",
      () => new Promise(() => {}),
      { timeoutMs: 10_000, signal: controller.signal })
    setTimeout(() => controller.abort(), 30)
    const error = await pending.then(() => null, (caught) => caught)
    expect(error?.name).toBe("AbortError")
    expect(error?.innerStage).toBe("composer-readback")
    expect(error?.notDispatched).toBe(true)
    expect(error?.clickNotDelivered).toBe(true)
  })
  test("uniqueVisible hanging count respects abort and settle bound", async () => {
    const controller = new AbortController()
    const page = { locator: () => ({ filter: () => ({
      count: () => new Promise(() => {}) }) }) }
    const pending = uniqueVisible(page, "#x",
      { settleMs: 10_000, stage: "control", signal: controller.signal })
    setTimeout(() => controller.abort(), 30)
    const error = await pending.then(() => null, (caught) => caught)
    expect(error?.name).toBe("AbortError")
    const layout = await uniqueVisible(page, "#x",
      { settleMs: 60, stage: "control" })
      .then(() => null, (caught) => caught)
    expect(layout?.message).toContain("BROWSER_LAYOUT_CHANGED: control")
  })
})

describe("H58-3 dispatch-boundary re-proof", () => {
  test("unchanged wrong trigger label no longer skips model proof", async () => {
    const selectors = { ...SELECTORS, modelTrigger: "#t",
      modelOptions: ".opt", modelIdAttribute: "text" }
    const { page, state } = mockPage(
      { triggerLabel: "Model B", selectors })
    const { error } = await run(page, state, {
      expectedModel: { value: "Model A", name: "Model A" } }, selectors)
    expect(error?.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-model-unproven")
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("origin switch during beforeSubmit refuses at dispatch gate", async () => {
    const { page, state } = mockPage()
    const { error } = await run(page, state, {
      beforeSubmit: async () => {
        state.url = "https://accounts.example.test/login"
      } })
    expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error?.notDispatched).toBe(true)
    expect(error?.message).toContain("send the same turn again")
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("same-origin composer remount (account/thread switch) refuses", async () => {
    const { page, state } = mockPage()
    const { error } = await run(page, state, {
      beforeSubmit: async () => { state.node = state.makeNode() } })
    expect(error?.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error?.innerStage).toBe("conflict-surface-drift")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("nothing was dispatched")
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("selectModel with site refuses foreign origin before mutation", async () => {
    const { page, state } = mockPage()
    state.url = "https://evil.example.test/chat"
    let selected = 0
    const base = page.locator
    page.locator = (selector) => selector === "#ms"
      ? { filter: () => page.locator(selector),
          count: async () => 1, isEnabled: async () => true,
          getAttribute: async () => null,
          selectOption: async () => { selected++ },
          evaluate: async () => true }
      : base(selector)
    const error = await selectModel(page,
      { ...SELECTORS, modelSelect: "#ms" },
      { value: "m1", name: "Model A", scope: {} }, { site })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED")
    expect(error?.notDispatched).toBe(true)
    expect(selected).toBe(0)
  })
  test("discovery mints no catalogue after tab leaves the site", async () => {
    const selectors = { ...SELECTORS, modelSelect: "#ms" }
    const { page, state } = mockPage({ selectors })
    const base = page.locator
    page.locator = (selector) => {
      if (selector !== "#ms") return base(selector)
      const select = {
        filter: () => select, count: async () => 1,
        isEnabled: async () => true,
        getAttribute: async () => null,
        locator: () => ({ evaluateAll: async () => {
          state.url = "https://evil.example.test/chat"
          return [{ value: "m1", name: "Model A",
            disabled: false, badges: [], checked: true }]
        } })
      }
      return select
    }
    const error = await discoverUIModels(page, site, selectors)
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED")
  })
})

describe("H58-6/H58-4 freshChat and attachment guards", () => {
  test("freshChat preserves foreign draft: no click, no navigation", async () => {
    const { page, state } = mockPage()
    state.composerValue = "my unsent draft"
    const error = await freshChat(page, site, SELECTORS)
      .then(() => null, (caught) => caught)
    expect(error?.message)
      .toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error?.innerStage).toBe("fresh-chat-draft")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("draft was preserved")
    expect(state.composerValue).toBe("my unsent draft")
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })
  test("freshChat with exact expected draft proceeds", async () => {
    const { page, state } = mockPage()
    state.composerValue = "our leftover prompt"
    state.answers = ["old"]
    await freshChat(page, site, SELECTORS,
      { expectedDrafts: ["our leftover prompt"] })
    expect(state.newChatClicks).toBe(1)
    expect(state.composerValue).toBe("")
  })
  test("freshChat refuses foreign attachment, preserves it", async () => {
    const { page, state } = mockPage({ attachment: true })
    const error = await freshChat(page, site, SELECTORS)
      .then(() => null, (caught) => caught)
    expect(error?.innerStage).toBe("composer-attachment")
    expect(error?.notDispatched).toBe(true)
    expect(state.newChatClicks).toBe(0)
    expect(state.navigations).toBe(0)
  })
  test("sendChat refuses foreign attachment before fill/dispatch", async () => {
    const { page, state } = mockPage({ attachment: true })
    const { error } = await run(page, state)
    expect(error?.message)
      .toContain("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error?.innerStage).toBe("composer-attachment")
    expect(error?.notDispatched).toBe(true)
    expect(state.fills).toBe(0)
    expect(state.sent).toBe(0)
    expect(state.submitted).toBe(0)
  })
  test("attachment scan: file input with files and remove chip count", async () => {
    const chip = { tagName: "BUTTON", childNodes: [],
      getAttribute: (name) => name === "aria-label"
        ? "Remove attachment report.pdf" : null,
      getBoundingClientRect: () => ({ width: 20, height: 20 }) }
    const fileInput = { tagName: "INPUT", files: [{ name: "r.pdf" }],
      getAttribute: () => null,
      getBoundingClientRect: () => ({ width: 0, height: 0 }) }
    const container = { parentElement: null,
      querySelectorAll: () => [fileInput, chip] }
    const composer = { tagName: "TEXTAREA", parentElement: container,
      closest: () => container, contains: () => false }
    globalThis.document = {
      querySelectorAll: () => [composer] }
    const page = { evaluate: async (fn, arg) => fn(arg) }
    expect(await detectComposerAttachment(page, SELECTORS)).toBe(true)
    fileInput.files = []
    chip.getAttribute = (name) => name === "data-testid"
      ? "attachment-button" : "Attach files"
    expect(await detectComposerAttachment(page, SELECTORS)).toBe(false)
  })
})

describe("H58-9 turn-pair extraction", () => {
  const text = (value) => ({ nodeType: 3, textContent: value })
  const el = (tagName, children = [], attrs = {}) => ({
    nodeType: 1, tagName, childNodes: children,
    getAttribute: (name) => attrs[name] ?? null,
    matches: () => false,
    contains: () => false,
    querySelectorAll: () => []
  })
  test("hidden/action dropped, cells separated, PRE indent, link kept", async () => {
    const answer = el("DIV", [
      el("P", [text("Result "),
        el("A", [text("docs")], { href: "https://example.test/x" }),
        el("SPAN", [text("secret hidden")], { hidden: "" }),
        el("SPAN", [text("aria hidden")],
          { "aria-hidden": "true" })]),
      el("TABLE", [el("TR", [
        el("TD", [text("alpha")]), el("TD", [text("beta")])])]),
      el("PRE", [text("if (x) {\n    return 1\n}")]),
      el("BUTTON", [text("Copy")]),
      el("DIV", [text("Edit")], { role: "button" })
    ])
    const user = el("DIV", [text("question")])
    const assistant = el("DIV", [answer])
    assistant.querySelectorAll = () => [answer]
    const selectors = { turn: ".msg", turnAnswer: ".content",
      turnExclude: ".meta" }
    const page = { locator: () => ({ filter: () => ({
      evaluateAll: async (fn, arg) => fn([user, assistant], arg) }) }) }
    const snapshot = await readTurnPairSnapshot(page, selectors)
    expect(snapshot[0].text).toBe("question")
    const extracted = snapshot[1].answers[0]
    expect(extracted).toContain("Result docs (https://example.test/x)")
    expect(extracted).not.toContain("secret hidden")
    expect(extracted).not.toContain("aria hidden")
    expect(extracted).toContain("alpha | beta")
    expect(extracted).toContain("\n    return 1")
    expect(extracted).not.toContain("Copy")
    expect(extracted).not.toContain("Edit")
  })
})
