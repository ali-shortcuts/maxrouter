// Agent-coding scenarios: a coding agent inside Magpie pastes large code,
// many constraints, receives long code answers and follows up in one
// conversation. Exact preservation at every hop; precise bounds, never
// silent truncation. Synthetic code only.
import { test, expect } from "bun:test"
import { transcriptOf, sendChat } from "../../src/browser/ui.mjs"
import { messageKeys, ConversationPool, digest } from "../../src/browser/conversations.mjs"
import { defineBrowserProvider } from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

const codeBlock = (lines) => "```ts\n" + Array.from({ length: lines },
  (_, i) => `export const value${i} = compute(${i}, "param-${i}", { flag: ${i % 2 === 0} })`).join("\n") + "\n```"

test("agent-coding: large code payload preserved exactly through transcript wrapping", () => {
  const code = codeBlock(1500) // ~90k chars, inside the 256k transcript bound
  const prompt = transcriptOf([{ role: "user", content: `Review this file:\n${code}` }])
  expect(prompt).toContain(code)
  expect(prompt.length).toBeGreaterThan(code.length)
})

test("agent-coding: oversized payload fails precisely, never silently truncated", () => {
  const code = codeBlock(4500) // >256k transcript bound
  expect(() => transcriptOf([{ role: "user", content: code }])).toThrow("BROWSER_TRANSCRIPT_TOO_LARGE")
})

test("agent-coding: many parameters/constraints preserved exactly host -> plugin", async () => {
  const constraints = Array.from({ length: 200 }, (_, i) =>
    `Constraint ${i}: keep parameter p${i}="${i * 7}" and never rename fn_${i}()`).join("\n")
  const original = BrowserRuntime.prototype.chatTurn
  let seen
  BrowserRuntime.prototype.chatTurn = async (profile, request) => {
    seen = request
    return { text: "done", conversationId: "conv-x", cached: false }
  }
  const hooks = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const loader = await hooks.auth.loader(async () =>
      ({ type: "oauth", access: newProfileId(), refresh: "browser:duckai" }))
    const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "current", messages: [{ role: "user", content: constraints }] })
    })
    expect(response.status).toBe(200)
    expect(seen.messages[0].content).toBe(constraints)
    expect(transcriptOf(seen.messages)).toContain(constraints)
  } finally { BrowserRuntime.prototype.chatTurn = original; await hooks.dispose() }
})

const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function mockPage({ answer = "OK", truncateAt = Infinity } = {}) {
  const state = { composerValue: "", answers: [], sent: 0, submitted: 0, sentPrompt: "" }
  // One persistent composer element: sendChat stamps its identity
  // (__maxrouterComposerKey, H61-6 fail-closed) and re-proves the same
  // element at dispatch, so evaluate must receive (node, arg) on the
  // same node every call, with value/innerText tracking the draft.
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
      evaluateAll: async (fn) => fn([]), ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    keyboard: { press: async () => {} },
    // Send-candidate scan (ui.mjs resolveSendControl): one map-tier
    // candidate; challenge scan reports no interactive challenge.
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.token
        ? [{ index: 0, tier: 0, disabled: false, area: 1000 }] : false,
    locator: (selector) => {
      if (selector.includes("recaptcha")) return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant) {
        const locator = {
          filter: () => locator, count: async () => state.answers.length,
          nth: (index) => control({
            innerText: async () => state.answers[index],
            locator: () => control({ count: async () => 1 })
          }),
          evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
        }
        return locator
      }
      if (selector === SELECTORS.error) return control({ count: async () => 0 })
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer) return control({
        fill: async (text) => { state.composerValue = text.slice(0, truncateAt) }
      })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send=")) return control({
        click: async (options) => {
          if (options?.trial) return // actionability probe, not a dispatch
          // A real site clears the composer on dispatch; that clear
          // beside the stamped element is the dispatch-bound evidence
          // sendChat requires before serving the landed answer.
          state.sent++; state.sentPrompt = state.composerValue
          state.composerValue = ""; state.answers.push(answer)
        }
      })
      return control()
    }
  }
  return { page, state }
}
const site = siteById("gemma")

test("agent-coding: 90k composer fill read-back exact; site truncation refused pre-submit", async () => {
  const prompt = codeBlock(1500)
  const ok = mockPage()
  const text = await sendChat(ok.page, site, SELECTORS, { prompt, timeoutMs: 15_000 })
  expect(text).toBe("OK")
  expect(ok.state.sentPrompt).toBe(prompt)
  const truncated = mockPage({ truncateAt: 10_000 })
  await expect(sendChat(truncated.page, site, SELECTORS, {
    prompt, onSubmit: () => { truncated.state.submitted++ }
  })).rejects.toThrow("BROWSER_COMPOSER_MISMATCH")
  expect(truncated.state.submitted).toBe(0)
  expect(truncated.state.sent).toBe(0)
})

test("agent-coding: long code answer returns intact; oversized answer precise", async () => {
  const answer = codeBlock(8000) // ~480k chars
  const { page } = mockPage({ answer })
  const text = await sendChat(page, site, SELECTORS, { prompt: "write it", timeoutMs: 15_000 })
  expect(text).toBe(answer)
  const huge = mockPage({ answer: "x".repeat(2_000_001) })
  await expect(sendChat(huge.page, site, SELECTORS, { prompt: "write it", timeoutMs: 30_000 }))
    .rejects.toThrow("BROWSER_RESPONSE_TOO_LARGE")
})

test("agent-coding: multi-turn coding follow-up history exactness and branch refusal", async () => {
  const pool = new ConversationPool({ sharedPage: true })
  const shared = { isClosed: () => false, close: async () => {} }
  const turn1 = [{ role: "user", content: `Fix:\n${codeBlock(50)}` }]
  const entry = await pool.create(shared, { key: "coding-session", agent: "", model: "m" })
  pool.complete(entry, messageKeys(turn1), "patched")
  const turn2 = [...turn1, { role: "assistant", content: "patched" },
    { role: "user", content: "Now add tests for fn_1() keeping p1=\"7\"" }]
  expect(pool.find({ key: "coding-session", agent: "", model: "m", keys: messageKeys(turn2) }).entry).toBe(entry)
  // Editing earlier code is a branch, never a silent continuation.
  const edited = [{ role: "user", content: turn1[0].content.replace("value0", "valueX") },
    { role: "assistant", content: "patched" }, { role: "user", content: "continue" }]
  expect(() => pool.find({ key: "coding-session", agent: "", model: "m", keys: messageKeys(edited) }))
    .toThrow("BROWSER_CONVERSATION_CONFLICT")
  expect(digest("patched")).toMatch(/^[a-f0-9]{64}$/)
})
