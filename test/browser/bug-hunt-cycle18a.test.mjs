// Bug hunt cycle 18 lane A: Y1 cancel during the send-click wait or
// Enter recovery must never dispatch after the abort; Y4 picker
// ownership must fail closed when tagging/split-read fails. Stub
// DOM/locators only; no live site, no dispatch.
import { test, expect } from "bun:test"
import {
  abortedBeforeClickError, clickUIControl, discoverUIModels, sendChat
} from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const timeoutError = (log) => {
  const error = new Error(`locator.click: Timeout exceeded.\nCall log:\n${log}`)
  error.name = "TimeoutError"
  return error
}
const actionabilityTimeout = () => timeoutError(
  "  - attempting click action\n  - waiting for element to be visible, enabled and stable")

// --- Y1: clickUIControl abort threading -----------------------------------
test("clickUIControl: abort during the actionability wait never dispatches the click", async () => {
  const controller = new AbortController()
  let realClicks = 0, trialClicks = 0
  const control = { click: async (options) => {
    if (options?.trial) { trialClicks++; throw actionabilityTimeout() }
    realClicks++
  } }
  const pending = clickUIControl(control,
    { stage: "send-click", timeoutMs: 5_000, signal: controller.signal })
  setTimeout(() => controller.abort(), 60)
  const error = await pending.then(() => null, (caught) => caught)
  expect(error?.name).toBe("AbortError")
  expect(error?.innerStage).toBe("send-click")
  expect(error?.clickNotDelivered).toBe(true)
  expect(error?.notDispatched).toBe(true)
  expect(trialClicks).toBeGreaterThan(0)
  expect(realClicks).toBe(0)
})

test("clickUIControl: already-aborted signal never touches the control", async () => {
  const controller = new AbortController()
  controller.abort()
  let clicks = 0
  const error = await clickUIControl({ click: async () => { clicks++ } },
    { stage: "model-picker-open", signal: controller.signal })
    .then(() => null, (caught) => caught)
  expect(error?.name).toBe("AbortError")
  expect(error?.innerStage).toBe("model-picker-open")
  expect(error?.notDispatched).toBe(true)
  expect(clicks).toBe(0)
})

test("clickUIControl: abort landing after the trial wait still stops the real click", async () => {
  const controller = new AbortController()
  let realClicks = 0
  const control = { click: async (options) => {
    if (options?.trial) { controller.abort(); return }
    realClicks++
  } }
  const error = await clickUIControl(control,
    { stage: "send-click", timeoutMs: 5_000, signal: controller.signal })
    .then(() => null, (caught) => caught)
  expect(error?.name).toBe("AbortError")
  expect(error?.innerStage).toBe("send-click")
  expect(error?.notDispatched).toBe(true)
  expect(realClicks).toBe(0)
})

test("clickUIControl: without abort the real click fires exactly once; obstructed keeps its exact shape", async () => {
  const controller = new AbortController()
  let realClicks = 0
  await clickUIControl({ click: async (options) => {
    if (!options?.trial) realClicks++
  } }, { stage: "send-click", timeoutMs: 5_000, signal: controller.signal })
  expect(realClicks).toBe(1)
  // A transient overlay gets the whole bound to clear (as the single
  // long click waited); only bound expiry classifies obstructed.
  const started = Date.now()
  const error = await clickUIControl({ click: async () => {
    throw timeoutError("  - attempting click action\n  - <div> intercepts pointer events")
  } }, { stage: "send-click", timeoutMs: 300, signal: controller.signal })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_CONTROL_OBSTRUCTED")
  expect(error?.innerStage).toBe("send-click")
  expect(error?.clickNotDelivered).toBe(true)
  expect(Date.now() - started).toBeGreaterThanOrEqual(280)
})

test("monitor: pre-dispatch abort pinpoints cancelled + send-click + no next step", () => {
  const controller = new AbortController()
  controller.abort()
  const event = sanitizeBugEvent({
    site: "gemma", operation: "chat", stage: "chat-turn",
    outcome: "cancelled",
    error: abortedBeforeClickError(controller.signal, "send-click"),
    retry: { dispatched: false } })
  expect(event.detail.cause).toBe("cancelled")
  expect(event.detail.nextAction).toBe("none")
  expect(event.detail.innerStage).toBe("send-click")
})

// --- Y1: sendChat cancel paths ---------------------------------------------
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function mockPage({ sendClickError = null, sendTrialWaits = false } = {}) {
  const state = { composerValue: "", answers: [], sent: 0, enterPresses: 0,
    // One persistent composer element for the identity stamp
    // (7117517f) write/read-back.
    composerNode: { isContentEditable: false } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      click: async () => {},
      focus: async () => {},
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => {
        if (fn.toString().includes("activeElement")) return true
        state.composerNode.value = state.composerValue
        state.composerNode.innerText = state.composerValue
        return fn(state.composerNode, arg)
      },
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async (key) => {
      if (key !== "Enter") return
      state.enterPresses++
      state.sent++; state.composerValue = ""; state.answers.push("OK")
    } },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha")) return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant) {
        const locator = {
          filter: () => locator,
          count: async () => state.answers.length,
          nth: (index) => control({
            innerText: async () => state.answers[index],
            locator: () => control({ count: async () => 1 })
          }),
          evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
        }
        return locator
      }
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector === SELECTORS.busy)
        return control({ evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer)
        return control({ fill: async (text) => { state.composerValue = text } })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) {
            if (sendTrialWaits) throw actionabilityTimeout()
            return
          }
          if (sendClickError) throw sendClickError
          state.sent++; state.composerValue = ""; state.answers.push("OK")
        } })
      return control()
    }
  }
  return { page, state }
}
const gemma = siteById("gemma")

test("sendChat: cancel during the send-click wait dispatches nothing, exact not-dispatched abort", async () => {
  const { page, state } = mockPage({ sendTrialWaits: true })
  const controller = new AbortController()
  const error = await sendChat(page, gemma, SELECTORS, {
    prompt: "hello", signal: controller.signal, timeoutMs: 10_000,
    onSubmit: () => setTimeout(() => controller.abort(), 60)
  }).then(() => null, (caught) => caught)
  expect(error?.name).toBe("AbortError")
  expect(error?.innerStage).toBe("send-click")
  expect(error?.notDispatched).toBe(true)
  expect(state.sent).toBe(0)
  expect(state.enterPresses).toBe(0)
  expect(state.composerValue).toBe("hello")
})

test("sendChat: cancel during Enter-recovery proof never presses Enter", async () => {
  // Send click provably not delivered (actionability timeout); the
  // cancel lands inside the not-dispatched proof window that used
  // to run on to Enter regardless.
  const { page, state } = mockPage({ sendClickError: actionabilityTimeout() })
  const controller = new AbortController()
  const error = await sendChat(page, gemma, SELECTORS, {
    prompt: "hello", signal: controller.signal, timeoutMs: 10_000,
    onSubmit: () => setTimeout(() => controller.abort(), 300)
  }).then(() => null, (caught) => caught)
  expect(error?.name).toBe("AbortError")
  expect(error?.innerStage).toBe("send-click")
  expect(error?.notDispatched).toBe(true)
  expect(state.sent).toBe(0)
  expect(state.enterPresses).toBe(0)
})

// --- Y4: picker ownership fail-closed --------------------------------------
class FakeNode {
  constructor(tag, { attrs = {}, text = "" } = {}) {
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.ownText = text
    this.children = []
    this.parentElement = null
    this.__style = { overflowY: "visible", display: "block", visibility: "visible", opacity: "1", pointerEvents: "auto" }
    this.__rect = { width: 200, height: 32, top: 0, bottom: 32, left: 0, right: 200 }
    this.scrollHeight = 0
    this.clientHeight = 0
    this.scrollTop = 0
    this.value = attrs.value ?? ""
    this.isContentEditable = false
  }
  get innerText() {
    return [this.ownText, ...this.children.map((child) => child.innerText)].filter(Boolean).join("\n")
  }
  get textContent() { return this.innerText }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node) } return this }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]) }
  contains(node) { return node === this || this.descendants().includes(node) }
  getAttribute(name) { return name in this.attrs ? String(this.attrs[name]) : null }
  hasAttribute(name) { return name in this.attrs }
  setAttribute(name, value) { this.attrs[name] = value }
  getBoundingClientRect() { return this.__rect }
  getRootNode() { return {} }
  matches(selector) {
    return selector.split(",").some((part) => {
      part = part.trim()
      if (part === "*") return true
      if (part.startsWith("#")) return this.attrs.id === part.slice(1)
      const attr = /^([a-z]*)\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(part)
      if (attr) return (!attr[1] || this.tagName === attr[1].toUpperCase()) &&
        (attr[3] === undefined ? attr[2] in this.attrs : String(this.attrs[attr[2]]) === attr[3])
      return this.tagName === part.toUpperCase()
    })
  }
  querySelectorAll(selector) {
    if (selector === "*") return this.descendants()
    return this.descendants().filter((node) => node.matches(selector))
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }
}

// Pre-visible options the trigger does not claim (aria-expanded
// false): ownership must be proven by tagging + causality.
function pickerFixture({ taggingFails = false, splitFails = false } = {}) {
  const state = { triggerClicks: 0, escapes: 0 }
  const body = new FakeNode("body")
  const html = new FakeNode("html"); html.append(body)
  const composer = new FakeNode("textarea", { attrs: { id: "composer" } })
  const trigger = new FakeNode("button", { attrs: { id: "trigger", "aria-expanded": "false" } })
  const menu = new FakeNode("div", { attrs: { role: "menu", id: "menu" } })
  const optionNodes = ["a", "b"].map((value, index) => {
    const node = new FakeNode("button", {
      attrs: { role: "menuitemradio", "data-testid": value,
        "aria-checked": index === 0 ? "true" : "false" },
      text: `Model ${value.toUpperCase()}`
    })
    menu.append(node)
    return node
  })
  body.append(trigger, menu, composer)
  menu.clientHeight = 64
  menu.scrollHeight = 64
  const selectors = {
    composer: "#composer", send: "#send", modelTrigger: "#trigger",
    modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid"
  }
  const withGlobals = (fn, arg) => {
    const prevDoc = globalThis.document, prevStyle = globalThis.getComputedStyle
    globalThis.document = {
      documentElement: html, body,
      querySelectorAll: (selector) => {
        if (selector === selectors.composer) return [composer]
        if (selector === selectors.modelTrigger) return [trigger]
        if (selector === selectors.modelOptions) return optionNodes
        return body.querySelectorAll(selector)
      },
      getElementById: (id) => body.descendants().find((node) => node.attrs.id === id) || null
    }
    globalThis.getComputedStyle = (node) => node.__style
    try { return fn(arg) } finally {
      globalThis.document = prevDoc; globalThis.getComputedStyle = prevStyle
    }
  }
  const control = (node, extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, innerText: async () => node?.innerText ?? "",
      getAttribute: async (name) => node?.getAttribute(name) ?? null,
      evaluate: async (fn, arg) => withGlobals(() => fn(node, arg)),
      evaluateAll: async (fn, arg) => withGlobals(() => fn([], arg)),
      first: () => ({ waitFor: async () => {} }),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async (key) => { if (key === "Escape") state.escapes++ } },
    evaluate: async (fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false : withGlobals(fn, arg),
    locator: (selector) => {
      if (selector === selectors.modelOptions) return control(null, {
        count: async () => optionNodes.length,
        evaluateAll: async (fn, arg) => {
          const source = fn.toString()
          if (taggingFails && source.includes("setAttribute"))
            throw new Error("detached during tagging")
          if (splitFails && source.includes("data-maxrouter-preexisting")
            && !source.includes("setAttribute"))
            throw new Error("detached during split read")
          return withGlobals(() => fn(optionNodes, arg))
        },
        first: () => ({ waitFor: async () => {} })
      })
      if (selector === selectors.modelTrigger) return control(trigger, {
        click: async (options) => { if (!options?.trial) state.triggerClicks++ }
      })
      if (selector === selectors.composer) return control(composer)
      return control(null)
    }
  }
  return { page, selectors, state }
}
const FAST = { pickerCollect: { settleMs: 2, stabilityMs: 2, maxSteps: 8, maxMs: 5_000 } }

test("picker: ownership tagging failure fails closed before clicking the trigger", async () => {
  const { page, selectors, state } = pickerFixture({ taggingFails: true })
  const error = await discoverUIModels(page, gemma, selectors,
    { ...FAST, signal: new AbortController().signal })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_LAYOUT_CHANGED: model-picker")
  expect(error?.message).toContain("ownership tagging failed")
  expect(error?.message).toContain("close other open menus in the site tab and retry")
  expect(error?.innerStage).toBe("model-picker")
  // Both menus untouched: no trigger toggle, no cleanup Escape.
  expect(state.triggerClicks).toBe(0)
  expect(state.escapes).toBe(0)
})

test("picker: ownership split-read failure fails closed instead of listing unowned rows", async () => {
  const { page, selectors, state } = pickerFixture({ splitFails: true })
  const error = await discoverUIModels(page, gemma, selectors,
    { ...FAST, signal: new AbortController().signal })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_LAYOUT_CHANGED: model-picker")
  expect(error?.message).toContain("ownership read failed")
  expect(error?.message).toContain("close other open menus in the site tab and retry")
  expect(error?.innerStage).toBe("model-picker")
  expect(state.triggerClicks).toBe(1)
  expect(state.escapes).toBe(0)
})
