// Duck.ai multi-turn heading behaviour fixtures against the production
// selector. Whether older turns keep data-response-heading="active" is
// unverified live (one turn observed); both shapes are fixture-proven
// here and the "moves" shape must fail precisely, never as a bare
// timeout and never by accepting changed text. Synthetic DOM only.
import { test as bunTest, expect } from "bun:test"
// Completion stability windows (burst-pause proof) exceed bun's 5 s default.
const test = (name, fn, opts) => typeof fn === "object" ? bunTest(name, opts, fn.timeout ?? 25_000) : bunTest(name, fn, 25_000)
import { createHash } from "node:crypto"
import { sendChat } from "../../src/browser/ui.mjs"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"

const hash = (text) => createHash("sha256").update(text).digest("hex")
const SELECTORS = selectorMap(siteById("duckai"))

function mockDuck({ headingMoves }) {
  const state = { composerValue: "", answers: [], sent: 0, sentAt: 0 }
  // One persistent composer element, exactly as Playwright's
  // evaluate(fn, arg) sees it: the identity stamp (H61-6, 7117517f)
  // is written to and read back from the same node.
  const composerNode = {
    isContentEditable: false,
    get value() { return state.composerValue },
    set value(next) { state.composerValue = next },
    get innerText() { return state.composerValue },
    set innerText(next) { state.composerValue = next }
  }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://duck.ai/",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) {
        const locator = {
          filter: () => locator,
          count: async () => state.answers.length,
          nth: (index) => control({
            innerText: async () => state.answers[index],
            locator: () => control({ count: async () => 0 })
          }),
          evaluateAll: async (fn, arg) => fn(state.answers.map((text) => ({ innerText: text })), arg)
        }
        return locator
      }
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn(
        state.sentAt && Date.now() - state.sentAt < 300
          ? [{ matches: () => false, getAttribute: () => null, parentElement: null, getRootNode: () => ({}) }] : []) })
      if (selector === SELECTORS.composer) return control({
        fill: async (text) => { state.composerValue = text }
      })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async () => {
          state.sent++; state.sentAt = Date.now(); state.composerValue = ""
          const answer = `answer-${state.sent}`
          if (headingMoves && state.answers.length) state.answers = [answer]
          else state.answers.push(answer)
        }
      })
      return control()
    }
  }
  return { page, state }
}

test("duck heading stays on every turn: second turn completes by count growth", async () => {
  const { page, state } = mockDuck({ headingMoves: false })
  const site = siteById("duckai")
  expect(await sendChat(page, site, SELECTORS, { prompt: "one", timeoutMs: 10_000 })).toBe("answer-1")
  expect(await sendChat(page, site, SELECTORS, {
    prompt: "two", timeoutMs: 10_000, expectedAnswers: 1, expectedAnswerHashes: [hash("answer-1")]
  })).toBe("answer-2")
  expect(state.sent).toBe(2)
})

test("duck heading moves to newest turn: precise ambiguous failure, no replay, no changed-text acceptance", async () => {
  const { page, state } = mockDuck({ headingMoves: true })
  const site = siteById("duckai")
  expect(await sendChat(page, site, SELECTORS, { prompt: "one", timeoutMs: 10_000 })).toBe("answer-1")
  const started = Date.now()
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "two", timeoutMs: 30_000, expectedAnswers: 1, expectedAnswerHashes: [hash("answer-1")]
  }).then(() => null, (caught) => caught)
  expect(error).not.toBeNull()
  expect(error.message).toContain("BROWSER_AMBIGUOUS_RESPONSE")
  expect(error.message).not.toContain("BROWSER_RESPONSE_TIMEOUT")
  // The diagnostic names the drift shape without leaking answer text.
  expect(error.message).toMatch(/count did not grow|heading/i)
  expect(error.message).not.toContain("answer-2")
  expect(Date.now() - started).toBeLessThan(15_000)
  expect(state.sent).toBe(2) // exactly one dispatch for turn two, never replayed
})
