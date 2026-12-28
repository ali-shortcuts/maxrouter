// Opt-in turn-pair mode fixtures (G4F mechanism). Synthetic DOM only:
// no website traffic, and the G4F production map stays fail-closed.
import { test as bunTest, expect } from "bun:test"
// Completion stability windows (burst-pause proof) exceed bun's 5 s default.
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { createHash } from "node:crypto"
import { sendChat, assertAnswerHistory, inspectTurnState, freshChat } from "../../src/browser/ui.mjs"
import { siteById, selectorMap, requireChatMapping } from "../../src/browser/sites.mjs"

const hash = (text) => createHash("sha256").update(text).digest("hex")
const TP = {
  composer: "#c", send: "#s", newChat: "#n", busy: "#busy", error: ".err",
  turnMode: "turn-pair", turn: ".msg", turnAnswer: ".content_inner", turnExclude: ".meta"
}

// Minimal fake DOM node: enough for the structural snapshot walker
// (childNodes / matches / tagName / textContent), nothing more.
function el(tag, className = "", children = []) {
  const node = {
    nodeType: 1, tagName: tag.toUpperCase(), className,
    childNodes: children.map((child) => typeof child === "string"
      ? { nodeType: 3, textContent: child } : child),
    matches(selector) {
      return selector.split(",").some((part) => part.trim().startsWith(".")
        && className.split(/\s+/).includes(part.trim().slice(1)))
    },
    querySelectorAll(selector) {
      const found = []
      const walk = (current) => {
        for (const child of current.childNodes) {
          if (child.nodeType !== 1) continue
          if (child.matches(selector)) found.push(child)
          walk(child)
        }
      }
      walk(node)
      return found
    },
    getBoundingClientRect: () => ({ width: 200, height: 40 }),
    get textContent() {
      return node.childNodes.map((child) => child.nodeType === 3 ? child.textContent : child.textContent).join("")
    },
    get innerText() { return node.textContent }
  }
  return node
}
const userTurn = (prompt, meta = " (4 words) Edit") =>
  el("div", "msg", [el("div", "content", [prompt]), el("span", "meta", [meta])])
const assistantTurn = (answer, meta = "provider/model ") =>
  el("div", "msg", [el("div", "content_inner", [el("span", "meta", [meta]), el("p", "", [answer])])])

function mockPage({ onSend, busyMs = 300, challenge = false } = {}) {
  const state = { composerValue: "", turns: [], sent: 0, submitted: 0, sentAt: 0, prompts: [] }
  // One persistent composer element (H58-3 identity stamp): a
  // fresh object per evaluate models a remount, not a stable tab.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => locator, waitFor: async () => {}, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const site = siteById("g4f")
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? challenge
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === TP.turn) return control({
        count: async () => state.turns.length,
        nth: (index) => control({ innerText: async () => state.turns[index]?.textContent ?? "" }),
        evaluateAll: async (fn, arg) => fn(state.turns, arg)
      })
      if (selector === TP.error) return control({ count: async () => 0 })
      if (selector === TP.busy) return control({ evaluateAll: async (fn) => fn(
        state.sentAt && Date.now() - state.sentAt < busyMs
          ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === TP.composer) return control({
        fill: async (text) => { state.composerValue = text }
      })
      if (selector === TP.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++; state.sentAt = Date.now()
          const prompt = state.composerValue
          state.prompts.push(prompt)
          state.composerValue = ""
          onSend(state, prompt)
        }
      })
      return control()
    }
  }
  return { page, state, site }
}
const standardSend = (answer) => (state, prompt) => {
  state.turns.push(userTurn(prompt), assistantTurn(answer))
}

test("turn-pair validation: explicit mode, required fields, no assistant mixing", () => {
  const g4f = siteById("g4f")
  // Production G4F map stays fail-closed: mechanism exists, evidence does not.
  expect(g4f.selectors.turnMode).toBeUndefined()
  expect(() => requireChatMapping(selectorMap(g4f))).toThrow("BROWSER_MAPPING_REQUIRED")
  const enabled = selectorMap(g4f, { turnMode: "turn-pair", turn: ".msg", turnAnswer: ".content_inner" })
  expect(() => requireChatMapping(enabled)).not.toThrow()
  // assistant + turn together is rejected, whichever layer adds it.
  expect(() => selectorMap(siteById("duckai"), { turnMode: "turn-pair", turn: ".msg", turnAnswer: ".a" }))
    .not.toThrow() // override replaces assistant mode wholesale
  expect(selectorMap(siteById("duckai"), { turnMode: "turn-pair", turn: ".msg", turnAnswer: ".a" }).assistant)
    .toBeUndefined()
  expect(() => requireChatMapping({ ...TP, assistant: ".a" })).toThrow("INVALID_TURN_MODE")
  expect(() => requireChatMapping({ ...TP, turnAnswer: undefined })).toThrow("INVALID_TURN_MODE")
  expect(() => requireChatMapping({ ...TP, turn: undefined })).toThrow("INVALID_TURN_MODE")
  expect(() => requireChatMapping({ composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#b", turn: ".msg" }))
    .toThrow("INVALID_TURN_MODE")
  expect(() => selectorMap(g4f, { turnMode: "sideways" })).toThrow("INVALID_TURN_MODE")
  expect(() => selectorMap(g4f, { doneScope: "everywhere" })).toThrow("INVALID_TURN_MODE")
  // done in turn-pair must be explicitly page-level.
  expect(() => requireChatMapping({ ...TP, busy: undefined, done: ".done" })).toThrow("INVALID_TURN_MODE")
  expect(() => requireChatMapping({ ...TP, busy: undefined, done: ".done", doneScope: "page" })).not.toThrow()
  // Existing assistant sites are untouched by the new fields.
  expect(selectorMap(siteById("duckai")).turnMode).toBeUndefined()
  expect(() => requireChatMapping(selectorMap(siteById("gemma")))).not.toThrow()
})

test("turn-pair completes one turn: alternation, prompt proof, metadata exclusion", async () => {
  const { page, state, site } = mockPage({ onSend: standardSend("OK") })
  const text = await sendChat(page, site, TP, {
    prompt: "Reply with exactly: OK", timeoutMs: 10_000,
    onSubmit: () => { state.submitted++ }
  })
  expect(text).toBe("OK")
  expect(state.sent).toBe(1)
  const turnState = await inspectTurnState(page, TP)
  expect(turnState.answers).toBe(1)
  expect(turnState.turns).toBe(2)
  expect(turnState.lastAnswer).toBe("OK")
  expect(turnState.alternation).toBe(true)
})

test("turn-pair multi-turn: history hashes prove odd-index answers", async () => {
  const answers = ["first", "second"]
  const { page, state, site } = mockPage({
    onSend: (s, prompt) => standardSend(answers[s.prompts.length - 1])(s, prompt)
  })
  expect(await sendChat(page, site, TP, { prompt: "one", timeoutMs: 10_000 })).toBe("first")
  await assertAnswerHistory(page, TP, [hash("first")])
  expect(await sendChat(page, site, TP, {
    prompt: "two", timeoutMs: 10_000, expectedAnswers: 1, expectedAnswerHashes: [hash("first")]
  })).toBe("second")
  await assertAnswerHistory(page, TP, [hash("first"), hash("second")])
  await expect(assertAnswerHistory(page, TP, [hash("first"), hash("tampered")]))
    .rejects.toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(state.sent).toBe(2)
})

test("turn-pair pre-submit count must be exactly 2*expectedAnswers", async () => {
  const { page, state, site } = mockPage({ onSend: standardSend("OK") })
  state.turns.push(userTurn("orphan"))
  await expect(sendChat(page, site, TP, { prompt: "hi", timeoutMs: 5_000 }))
    .rejects.toThrow("BROWSER_CHAT_NOT_EMPTY")
  expect(state.sent).toBe(0)
})

test("turn-pair assistant echoing the prompt still completes", async () => {
  const { page, site } = mockPage({ onSend: (s, prompt) => standardSend(prompt)(s, prompt) })
  expect(await sendChat(page, site, TP, { prompt: "echo me", timeoutMs: 10_000 })).toBe("echo me")
})

test("turn-pair prompt mismatch fails ambiguous, never returns user text", async () => {
  const { page, state, site } = mockPage({
    onSend: (s) => { s.turns.push(userTurn("someone elses prompt"), assistantTurn("OK")) }
  })
  await expect(sendChat(page, site, TP, { prompt: "my prompt", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(state.sent).toBe(1)
})

test("turn-pair +1 terminal (user turn only) fails ambiguous, no replay", async () => {
  const { page, state, site } = mockPage({
    onSend: (s, prompt) => { s.turns.push(userTurn(prompt)) }
  })
  const started = Date.now()
  await expect(sendChat(page, site, TP, { prompt: "hi", timeoutMs: 30_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(Date.now() - started).toBeLessThan(15_000)
  expect(state.sent).toBe(1)
})

test("turn-pair surplus turns fail ambiguous", async () => {
  const { page, state, site } = mockPage({
    onSend: (s, prompt) => { s.turns.push(userTurn(prompt), assistantTurn("a"), userTurn("x"), assistantTurn("b")) }
  })
  await expect(sendChat(page, site, TP, { prompt: "hi", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(state.sent).toBe(1)
})

test("turn-pair duplicate or missing turnAnswer in final turn fails ambiguous", async () => {
  const dup = mockPage({
    onSend: (s, prompt) => s.turns.push(userTurn(prompt),
      el("div", "msg", [el("div", "content_inner", ["a"]), el("div", "content_inner", ["b"])]))
  })
  await expect(sendChat(dup.page, dup.site, TP, { prompt: "hi", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  const missing = mockPage({
    onSend: (s, prompt) => s.turns.push(userTurn(prompt), el("div", "msg", [el("div", "other", ["a"])]))
  })
  await expect(sendChat(missing.page, missing.site, TP, { prompt: "hi", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
})

test("turn-pair user turn containing turnAnswer breaks alternation proof", async () => {
  const { page, site } = mockPage({
    onSend: (s, prompt) => s.turns.push(
      el("div", "msg", [el("div", "content_inner", [prompt])]), assistantTurn("OK"))
  })
  await expect(sendChat(page, site, TP, { prompt: "hi", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
})

test("turn-pair page-level done is terminal evidence without busy", async () => {
  const selectors = { ...TP, busy: undefined, done: ".done", doneScope: "page" }
  const { page, state, site } = mockPage({ onSend: standardSend("OK"), busyMs: 0 })
  const base = page.locator
  page.locator = (selector) => selector === ".done"
    ? { filter: () => ({ count: async () => state.sentAt ? 1 : 0 }) }
    : base(selector)
  expect(await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000 })).toBe("OK")
})

test("turn-pair freshChat requires zero turns", async () => {
  const { page, state, site } = mockPage({ onSend: standardSend("OK") })
  state.turns.push(userTurn("old"), assistantTurn("old answer"))
  const base = page.locator
  page.locator = (selector) => selector === TP.newChat
    ? { filter: () => ({ count: async () => 0 }) } : base(selector)
  page.goto = async () => ({ status: () => 200 })
  // Home navigation does not clear the turns: freshChat must fail closed.
  await expect(freshChat(page, site, TP, { settleTimeoutMs: 600 }))
    .rejects.toThrow("BROWSER_CHAT_NOT_EMPTY")
})
