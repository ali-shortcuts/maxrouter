import { describe, test, expect } from "bun:test"
import { EventEmitter } from "node:events"
import {
  createChatNetworkObserver, chatRefusalTerminal
} from "../../src/browser/ui.mjs"
import { sendDeepSeekChat } from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

// Final drivers lane: DeepSeek post-submit dispatch flags and the
// Duck/Gemma chat-POST observer accounting. Fixture/unit only.

const req = (url) => ({ method: () => "POST", url: () => url })
const res = (request, status) => ({
  request: () => request, url: () => request.url(), status: () => status
})

describe("chat-POST observer aux accounting", () => {
  test("pre-dispatch aux response after markDispatch is unattributable; retry in flight still vetoes", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, siteById("duckai"))
    const aux = req("https://duck.ai/duckchat/v1/chat")
    page.emit("request", aux)
    observer.markDispatch()
    // The aux POST started before dispatch; its late refusal must
    // neither count nor drive in-flight accounting negative.
    page.emit("response", res(aux, 418))
    expect(observer.state).toMatchObject({
      requests: 0, posts: 0, refusals: 0, failed: 0, inFlight: 0 })
    const chat = req("https://duck.ai/duckchat/v1/chat")
    page.emit("request", chat)
    page.emit("response", res(chat, 418))
    const retry = req("https://duck.ai/duckchat/v1/chat")
    page.emit("request", retry)
    expect(observer.state.inFlight).toBe(1)
    // Silence alone must not declare terminal over the in-flight retry.
    expect(chatRefusalTerminal(observer.state,
      { busy: false, now: Date.now() + 60_000 })).toBe(false)
    page.emit("response", res(retry, 418))
    expect(observer.state.inFlight).toBe(0)
    expect(chatRefusalTerminal(observer.state,
      { busy: false, now: Date.now() + 60_000 })).toBe(true)
    observer.detach()
  })

  test("aux title/feedback POSTs after dispatch neither cancel nor veto a refusal", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, siteById("gemma"))
    observer.markDispatch()
    const chat = req("https://gemmaai.online/api/chat/guest")
    page.emit("request", chat)
    page.emit("response", res(chat, 429))
    expect(observer.state.refusalsSinceOk).toBe(1)
    const title = req("https://gemmaai.online/api/chat/title")
    page.emit("request", title)
    // Aux in flight is not a recovering chat retry: no veto, and its
    // later ok must not cancel the chat refusal.
    expect(observer.state.inFlight).toBe(0)
    expect(chatRefusalTerminal(observer.state,
      { busy: false, now: Date.now() + 60_000 })).toBe(true)
    page.emit("response", res(title, 200))
    expect(observer.state).toMatchObject({
      requests: 1, posts: 1, ok: 0, refusalsSinceOk: 1, inFlight: 0 })
    observer.detach()
  })

  test("duplicate/unmatched terminal events never drive accounting negative", () => {
    const page = new EventEmitter()
    const observer = createChatNetworkObserver(page, siteById("duckai"))
    observer.markDispatch()
    const chat = req("https://duck.ai/duckchat/v1/chat")
    page.emit("request", chat)
    page.emit("response", res(chat, 200))
    page.emit("response", res(chat, 200))
    page.emit("requestfailed", chat)
    page.emit("response",
      res(req("https://duck.ai/duckchat/v1/chat"), 418))
    expect(observer.state).toMatchObject({
      requests: 1, posts: 1, ok: 1, refusals: 0, failed: 0, inFlight: 0 })
    observer.detach()
  })

  test("legacy count doubles clamp in-flight at zero, never negative", () => {
    expect(chatRefusalTerminal({
      requests: 0, posts: 1, failed: 1, refusals: 1, refusalsSinceOk: 1,
      ok: 0, lastRefusalAt: 0, lastRequestAt: 0
    }, { busy: false, now: 60_000 })).toBe(true)
  })
})

// DeepSeek fake surface: valid signed-in scan, one answer lands after
// the click, then the completion-time assert sees a broken surface.
// Whatever the assert throws, the turn was dispatched: it must never
// carry notDispatched, or reconciliation could resend it.
function deepSeekFakePage(brokenFinal) {
  const neutral = { color: "rgb(55, 65, 81)",
    backgroundColor: "rgba(0, 0, 0, 0)", borderColor: "rgb(209, 213, 219)" }
  const blue = { color: "rgb(37, 99, 235)",
    backgroundColor: "rgba(37, 99, 235, 0.12)",
    borderColor: "rgb(37, 99, 235)" }
  const rect = { x: 0, y: 0, width: 36, height: 36, left: 0, right: 36,
    top: 0, bottom: 36, centerX: 18, centerY: 18 }
  let postClickScans = 0, clicks = 0, draft = ""
  const scan = (over = {}) => ({
    pathname: "/", composerCount: 1, composerRect: rect,
    composerValue: draft, composerEditable: true,
    deepThink: { count: 1, style: neutral, rect },
    search: { count: 1, style: blue, rect },
    unnamedButtons: [{ rect, animated: false }, { rect, animated: false }],
    newChatCount: 1, newChatRect: rect, readAloudCount: 0,
    usageCostCount: 0, answers: [], answerShapeAmbiguous: false,
    busy: false, animatedCount: 0, errorKind: null, challenge: false,
    loginWall: false, freshHeading: true, ...over })
  const page = {
    evaluate: async () => {
      if (clicks === 0) return scan()
      // Answer lands, then the surface breaks (login wall / layout
      // drift) while completion is being confirmed. Counted from
      // the click, not total evaluates: pre-submit scan counts and
      // poll timing vary under load and must not let the turn
      // complete before the broken surface is ever observed.
      if (++postClickScans > 2) return scan(brokenFinal)
      return scan({ composerValue: "", answers: ["OK"],
        readAloudCount: 1, usageCostCount: 1 })
    },
    mouse: { click: async () => { clicks++; draft = "" } },
    locator: () => ({
      filter: () => ({
        count: async () => 1,
        fill: async (text) => { draft = text },
        inputValue: async () => draft
      })
    })
  }
  return { page, clicks: () => clicks }
}

describe("DeepSeek post-submit asserts never claim notDispatched", () => {
  // Login wall stops precisely at once. Layout drift is a
  // transient final-scan drift (D35-9/H22-12): the candidate
  // resets and observation continues, so a persistent drift
  // ends only at the observe bound as dispatched/uncertain,
  // never served and never resent. The fixture bound is
  // therefore short (3.5s, inside an explicit 15s test budget)
  // instead of the former 15s bound that outlived the default
  // 5s test timeout without ever reaching its verdict.
  for (const [name, broken, code, innerStage] of [
    ["login wall at completion", { loginWall: true, composerCount: 0,
      composerValue: null, answers: ["OK"] },
      "BROWSER_LOGIN_REQUIRED", "deepseek-composer"],
    ["layout drift at completion", { composerCount: 0,
      composerValue: null, answers: ["OK"] },
      "BROWSER_RESPONSE_TIMEOUT", "deepseek-answer-wait"]
  ]) {
    test(name, async () => {
      const { page, clicks } = deepSeekFakePage(broken)
      const error = await sendDeepSeekChat(page, siteById("deepseek"), {
        prompt: "hello", expectedAnswers: 0, timeoutMs: 3_500
      }).then(() => null, (e) => e)
      expect(clicks()).toBe(1)
      expect(error).toBeTruthy()
      expect(error.code).toBe(code)
      expect(error.innerStage).toBe(innerStage)
      expect(error.notDispatched).toBe(false)
      expect(error.dispatched).toBe(true)
      expect(error.message).not.toContain("nothing was dispatched")
    }, 15_000)
  }
})
