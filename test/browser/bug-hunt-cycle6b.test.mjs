// Bug hunt cycle 6 (fixer B): A10 answer-history tail offset,
// A9 DeepSeek pre-click error classification, A14 Arena no-click
// send classification. Synthetic surfaces only; no website traffic.
import { test as bunTest, expect } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createHash } from "node:crypto"
import {
  assertDeepSeekAnswerHistory, sendDeepSeekChat
} from "../../src/browser/deepseek-driver.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { sendChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const hash = (text) =>
  createHash("sha256").update(String(text).trim()).digest("hex")
const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

// ---- DeepSeek fake surface (reviewed Search-on shape) ----
const BLUE = { color: "rgb(37, 99, 235)",
  backgroundColor: "rgba(37, 99, 235, 0.12)",
  borderColor: "rgb(37, 99, 235)" }
const NEUTRAL = { color: "rgb(55, 65, 81)",
  backgroundColor: "rgba(0, 0, 0, 0)",
  borderColor: "rgb(209, 213, 219)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }

function deepSeekPage({ answers = [], fillThrows = false,
  mouseClick = null } = {}) {
  const state = { composerValue: "", clicks: 0 }
  const scan = () => ({
    pathname: "/", composerCount: 1, composerRect: RECT,
    composerValue: state.composerValue, composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: RECT },
    search: { count: 1, style: BLUE, rect: RECT },
    unnamedButtons: [{ rect: RECT, animated: false },
      { rect: RECT, animated: false }],
    newChatCount: 1, newChatRect: RECT,
    readAloudCount: answers.length, usageCostCount: answers.length,
    answers, answerShapeAmbiguous: false,
    busy: false, animatedCount: 0, errorKind: null,
    challenge: false, termsOverlay: false, loginWall: false,
    freshHeading: false
  })
  const page = {
    evaluate: async () => scan(),
    mouse: mouseClick === null
      ? { click: async () => { state.clicks++ } }
      : mouseClick,
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => {
          if (fillThrows) throw new Error("locator.fill: Timeout 30000ms")
          state.composerValue = text
        },
        inputValue: async () => state.composerValue
      }
      return locator
    }
  }
  return { page, state }
}

// ---- A10: DeepSeek history tail offset ----
test("A10 deepseek: 128-hash tail of 130 answers proves at its offset", async () => {
  const answers = Array.from({ length: 130 }, (_, i) => `answer-${i}`)
  const tail = answers.slice(-128).map(hash)
  const { page } = deepSeekPage({ answers })
  const scan = await assertDeepSeekAnswerHistory(page, tail,
    { answerCount: 130 })
  expect(scan.doneCount).toBe(130)
  // additional: the new answer landed after the proven 130.
  const grown = deepSeekPage({ answers: [...answers, "answer-130"] })
  await assertDeepSeekAnswerHistory(grown.page, tail,
    { answerCount: 130, additional: 1 })
  // A tampered tail entry still fails closed, not dispatched.
  const tampered = [...tail]
  tampered[127] = hash("forged")
  const error = await rejects(assertDeepSeekAnswerHistory(page, tampered,
    { answerCount: 130 }))
  expect(error.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
  expect(error.notDispatched).toBe(true)
  expect(error.innerStage).toBe("deepseek-answers")
})

// ---- A10: turn-pair completion tail offset ----
function el(tag, className = "", children = []) {
  const node = {
    nodeType: 1, tagName: tag.toUpperCase(), className,
    childNodes: children.map((child) => typeof child === "string"
      ? { nodeType: 3, textContent: child } : child),
    matches(selector) {
      return selector.split(",").some((part) =>
        part.trim().startsWith(".")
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
      return node.childNodes.map((child) => child.nodeType === 3
        ? child.textContent : child.textContent).join("")
    },
    get innerText() { return node.textContent }
  }
  return node
}
const userTurn = (prompt) =>
  el("div", "msg", [el("div", "content", [prompt]),
    el("span", "meta", [" (4 words) Edit"])])
const assistantTurn = (answer) =>
  el("div", "msg", [el("div", "content_inner",
    [el("span", "meta", ["provider/model "]), el("p", "", [answer])])])
const TP = {
  composer: "#c", send: "#s", newChat: "#n", busy: "#busy",
  error: ".err", turnMode: "turn-pair", turn: ".msg",
  turnAnswer: ".content_inner", turnExclude: ".meta"
}

test("A10 turn-pair: completion proves retained tail at its offset", async () => {
  const prior = ["a0", "a1", "a2", "a3", "a4"]
  const state = { composerValue: "", sent: 0, sentAt: 0,
    // One persistent composer element: the identity stamp
    // (7117517f) is written to and read back from this node.
    composerNode: { isContentEditable: false },
    turns: prior.flatMap((answer, i) =>
      [userTurn(`q${i}`), assistantTurn(answer)]) }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => locator,
      waitFor: async () => {}, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => {
        state.composerNode.value = state.composerValue
        state.composerNode.innerText = state.composerValue
        return fn(state.composerNode, arg)
      },
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://g4f.dev/chat/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === TP.turn) return control({
        count: async () => state.turns.length,
        nth: (index) => control({
          innerText: async () => state.turns[index]?.textContent ?? "" }),
        evaluateAll: async (fn, arg) => fn(state.turns, arg)
      })
      if (selector === TP.error) return control({ count: async () => 0 })
      if (selector === TP.busy) return control({
        evaluateAll: async (fn) => fn(
          state.sentAt && Date.now() - state.sentAt < 300
            ? [{ matches: () => false, getAttribute: () => null,
              parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === TP.composer) return control({
        fill: async (text) => { state.composerValue = text } })
      if (selector === TP.send
          || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++
          state.sentAt = Date.now()
          const prompt = state.composerValue
          state.composerValue = ""
          state.turns.push(userTurn(prompt), assistantTurn("a5"))
        } })
      return control()
    }
  }
  // Only the last two hashes are retained; they sit at offset 3.
  const text = await sendChat(page, siteById("g4f"), TP, {
    prompt: "q5", timeoutMs: 10_000, expectedAnswers: 5,
    expectedAnswerHashes: [hash("a3"), hash("a4")]
  })
  expect(text).toBe("a5")
  expect(state.sent).toBe(1)
})

// ---- Arena fake surface ----
function arenaPage({ answers = [], clickSendResult = { ok: true, count: 1 } } = {}) {
  const state = { composerValue: "", actions: [] }
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: "Ask anything", editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: answers.map((text) => ({ text, modelLabel: null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: false,
    stop: { count: 0, enabled: false },
    termsDialog: false, loginCount: 0, errorCount: 0,
    quotaGate: null, mentions: [], battleMode: false,
    picker: null, modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      state.actions.push(arg.action)
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickSend": return clickSendResult
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}

test("A10 arena: continuation tail hashes prove at their offset", async () => {
  const answers = ["a0", "a1", "a2", "a3", "a4"]
  const { page } = arenaPage({ answers })
  const driver = createArenaCandidateDriver()
  const result = await driver.assertContinuation(page, {
    sectionId: "text", expectedAnswers: 5,
    expectedAnswerHashes: [hash("a3"), hash("a4")]
  })
  expect(result.answers).toBe(5)
  const error = await rejects(driver.assertContinuation(page, {
    sectionId: "text", expectedAnswers: 5,
    expectedAnswerHashes: [hash("a3"), hash("forged")]
  }))
  expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
  expect(error.notDispatched).toBe(true)
})

// ---- A14: Arena send that never clicked is not dispatched ----
test("A14 arena: clickSend ok:false shapes are not-dispatched, exact why", async () => {
  const cases = [
    [{ ok: false, what: "send", count: 0 }, "BROWSER_LAYOUT_CHANGED"],
    [{ ok: false, what: "send", count: 2 }, "BROWSER_LAYOUT_CHANGED"],
    [{ ok: false, what: "send", count: 1, disabled: true },
      "BROWSER_SEND_DISABLED"],
    [{ ok: false, what: "send", count: 1, obstructed: true,
      reason: "aria-hidden" }, "BROWSER_CONTROL_OBSTRUCTED"]
  ]
  for (const [clickSendResult, code] of cases) {
    const { page } = arenaPage({ clickSendResult })
    const driver = createArenaCandidateDriver()
    const error = await rejects(driver.sendTurn(page, {
      prompt: "hello", expectedAnswers: 0, section: "text",
      timeoutMs: 5_000 }))
    expect(error.code).toBe(code)
    expect(error.notDispatched).toBe(true)
    expect(error.innerStage).toBe("send-click")
    expect(error.message).toMatch(/nothing was (clicked or )?dispatched/)
  }
})

// ---- A9: DeepSeek pre-click errors are not dispatched ----
test("A9 deepseek: missing mouse click proof fails before onSubmit", async () => {
  const { page } = deepSeekPage({ mouseClick: {} })
  let submits = 0
  const error = await rejects(sendDeepSeekChat(page,
    siteById("deepseek"), { prompt: "hello", expectedAnswers: 0,
      onSubmit: () => { submits++ } }))
  expect(submits).toBe(0)
  expect(error.code).toBe("BROWSER_LAYOUT_CHANGED")
  expect(error.notDispatched).toBe(true)
  expect(error.innerStage).toBe("deepseek-control-click")
})

test("A9 deepseek: composer fill throw is coded not-dispatched", async () => {
  const { page, state } = deepSeekPage({ fillThrows: true })
  const error = await rejects(sendDeepSeekChat(page,
    siteById("deepseek"), { prompt: "hello", expectedAnswers: 0 }))
  expect(state.clicks).toBe(0)
  expect(error.notDispatched).toBe(true)
  expect(error.innerStage).toBe("composer-fill")
})

test("A9 deepseek: abort inside beforeSubmit is not-dispatched", async () => {
  const { page, state } = deepSeekPage()
  const controller = new AbortController()
  const error = await rejects(sendDeepSeekChat(page,
    siteById("deepseek"), { prompt: "hello", expectedAnswers: 0,
      signal: controller.signal,
      beforeSubmit: async () => { controller.abort() } }))
  expect(state.clicks).toBe(0)
  expect(error.notDispatched).toBe(true)
})

test("A9 deepseek: mouse click rejection stays uncertain dispatched", async () => {
  const { page } = deepSeekPage({
    mouseClick: { click: async () => {
      throw new Error("mouse.click: target closed") } } })
  let submits = 0
  const error = await rejects(sendDeepSeekChat(page,
    siteById("deepseek"), { prompt: "hello", expectedAnswers: 0,
      onSubmit: () => { submits++ } }))
  expect(submits).toBe(1)
  expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
  expect(error.dispatched).toBe(true)
  expect(error.notDispatched).toBe(false)
  expect(error.innerStage).toBe("deepseek-send-click")
})
