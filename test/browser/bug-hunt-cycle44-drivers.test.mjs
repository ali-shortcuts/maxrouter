// Bug hunt cycle 44 regressions (H42-3/H42-4):
// H42-3: DeepSeek completion proved the prior-answer history on a
// SECOND scan after the final scan that supplied the returned
// candidate text, and that history scan never bound its own last
// answer to the candidate. A thread switch between the two scans
// (foreign candidate, then the proven thread back in view for the
// history proof) served the foreign answer as success. Completion
// must prove history, thread identity, empty composer and the
// exact returned text on one and the same final scan.
// H42-4: Arena completion never checked the composer, so a new
// answer landing while the exact prompt draft was still unsent in
// the composer was served as this turn's answer. A retained exact
// draft beside a completed answer is not proven non-dispatch (the
// click was delivered and generation evidence exists), so it fails
// ambiguous / do-not-resend with the exact stage and next step.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { sendDeepSeekChat }
  from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}

// ---- Arena fake surface (cycle32 shape) ----
const MODEL_A = "claude-fixture-1"
function arenaPage({ onSend = null } = {}) {
  const state = { composerValue: "", answers: [],
    composerName: "Ask anything...", sends: 0,
    promptEcho: { exact: 0, body: 0 } }
  const snapshot = () => ({
    path: "/text",
    mode: { count: 1, current: "Chat" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: state.composerName, editable: true,
      value: state.composerValue },
    send: { count: state.composerValue ? 1 : 0,
      enabled: Boolean(state.composerValue) },
    newChat: { count: 1, kind: "button" },
    answers: state.answers.map((answer) => ({
      text: answer.text, modelLabel: answer.modelLabel ?? null,
      actions: { like: true, dislike: true, copy: true } })),
    generatingText: false, stop: { count: 0, enabled: false },
    termsDialog: false, loginCount: 0,
    errorCount: 0, errorTexts: [],
    composerKey: "composer-1", urlKey: "url-1",
    promptEcho: state.promptEcho,
    quotaGate: null, mentions: [], battleMode: false,
    picker: null, modeOptions: [], modalityOptions: []
  })
  const page = {
    isClosed: () => false,
    url: () => "https://arena.ai/text",
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (!arg || typeof arg !== "object" || !arg.action) return false
      switch (arg.action) {
        case "snapshot": return snapshot()
        case "fillComposer":
          state.composerValue = arg.arg.text
          return { ok: true, count: 1 }
        case "clickSend":
          state.sends++
          if (onSend) onSend(state)
          else state.composerValue = ""
          return { ok: true, count: 1 }
        default: return { ok: false, count: 0 }
      }
    }
  }
  return { page, state }
}
const arenaSend = (page, extra = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: "hello", expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })

describe("H42-4 Arena retained exact draft beside a landed answer", () => {
  test("foreign answer + own draft unsent: ambiguous, do-not-resend, never served", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      // The click landed but the exact draft stayed in the composer
      // while another prompt's answer completed in the thread.
      s.answers.push({ text: "other prompt answer",
        modelLabel: MODEL_A })
      s.composerName = "Ask followup..."
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(error.innerStage).toBe("composer-draft")
    // The Send click was delivered and a completed answer exists,
    // so non-dispatch is not proven: uncertain, never a clean retry.
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/exact prompt draft/i)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(1)
    expect(state.composerValue).toBe("hello")
  })

  test("healthy completion with cleared composer still returns", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.composerValue = ""
      s.answers.push({ text: "Real answer", modelLabel: MODEL_A })
      s.composerName = "Ask followup..."
    } })
    expect(await arenaSend(page)).toBe("Real answer")
    expect(state.sends).toBe(1)
  })

  test("a different follow-up draft typed during generation does not veto", async () => {
    const { page } = arenaPage({ onSend: (s) => {
      s.composerValue = "next question"
      s.answers.push({ text: "Real answer", modelLabel: MODEL_A })
      s.composerName = "Ask followup..."
      // Dispatch-bound evidence (H49-6): our prompt is newly
      // visible as the user message; the composer/path identity
      // pin beside a different draft alone no longer serves.
      s.promptEcho = { exact: 1, body: 1 }
    } })
    expect(await arenaSend(page)).toBe("Real answer")
  })
})

// ---- DeepSeek fake surface (cycle32/driver-mediums shape) ----
const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const RECT = { x: 0, y: 0, width: 32, height: 32, left: 0, right: 32,
  top: 0, bottom: 32, centerX: 16, centerY: 16 }
const PROMPT = "hello deepseek"
const PRIOR = "prior proven answer"
// postSubmit(postScanIndex, rapidFollowups) -> scan overrides after
// the send click. Before dispatch this is a continuation on
// /a/chat/one holding exactly the prior answer. Poll scans are
// 150ms apart; the completion final scan (and, in the old code, the
// separate history scan) follow a poll with no poll delay, so
// rapidFollowups counts those immediate re-reads deterministically
// regardless of timer overhead: 1 is the final scan, 2 the old
// separate history scan.
function dsPage(postSubmit) {
  const state = { dispatched: false, postScans: 0, rapid: 0,
    lastPostAt: 0, composerValue: "", clicks: 0 }
  const scan = () => {
    let over = {}
    if (state.dispatched) {
      state.postScans++
      const now = Date.now()
      state.rapid = now - state.lastPostAt < 75 ? state.rapid + 1 : 0
      state.lastPostAt = now
      over = postSubmit(state.postScans, state.rapid) ?? {}
    }
    const answers = over.answers ?? [PRIOR]
    return {
      pathname: over.pathname ?? "/a/chat/one",
      composerCount: 1, composerRect: RECT,
      composerValue: over.composerValue
        ?? (state.dispatched ? "" : state.composerValue),
      composerEditable: true,
      deepThink: { count: 1, style: NEUTRAL, rect: RECT },
      search: { count: 1, style: BLUE, rect: RECT },
      unnamedButtons: [{ rect: RECT, animated: false },
        { rect: RECT, animated: false }],
      newChatCount: 1, newChatRect: RECT,
      readAloudCount: answers.length, usageCostCount: answers.length,
      answers, answerShapeAmbiguous: false,
      busy: over.busy ?? false, animatedCount: 0,
      errorKind: null, challenge: false, loginWall: false,
      termsOverlay: false, freshHeading: false,
      urlKey: over.urlKey ?? "one"
    }
  }
  const page = {
    evaluate: async () => scan(),
    mouse: { click: async () => {
      state.clicks++
      state.dispatched = true
      state.composerValue = ""
    } },
    locator: () => {
      const locator = {
        filter: () => locator,
        count: async () => 1,
        fill: async (text) => { state.composerValue = text },
        inputValue: async () => state.composerValue
      }
      return locator
    }
  }
  return { page, state }
}
const dsSend = (page) => sendDeepSeekChat(page, siteById("deepseek"), {
  prompt: PROMPT, timeoutMs: 10_000, expectedAnswers: 1 })

describe("H42-3 DeepSeek completion proof binds the returned scan", () => {
  test("foreign candidate, proven thread back for history scan: never served", async () => {
    // Polls and the final scan show another thread (foreign prior +
    // foreign answer, same count); the separate history scan after
    // it shows the proven thread again. The old code proved history
    // on that second scan and returned the foreign candidate.
    const { page, state } = dsPage((_index, rapid) => rapid < 2
      ? { answers: ["other thread prior", "foreign answer"],
          pathname: "/a/chat/two", urlKey: "two" }
      : { answers: [PRIOR, "real answer"] })
    const error = await rejects(dsSend(page))
    expect(error.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(error.innerStage).toBe("deepseek-answers")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
  })

  test("exact draft retained on the final scan: ambiguous, never served", async () => {
    const { page, state } = dsPage((_index, rapid) => rapid === 1
      ? { answers: [PRIOR, "landed answer"], composerValue: PROMPT }
      : { answers: [PRIOR, "landed answer"] })
    const error = await rejects(dsSend(page))
    expect(error.code).toBe("BROWSER_AMBIGUOUS_RESPONSE")
    expect(error.innerStage).toBe("deepseek-composer-draft")
    expect(error.dispatched).toBe(true)
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/exact prompt draft/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.clicks).toBe(1)
  })

  test("healthy continuation returns the final scan's exact answer", async () => {
    const { page, state } = dsPage(() => ({
      answers: [PRIOR, "real answer"] }))
    expect(await dsSend(page)).toBe("real answer")
    expect(state.clicks).toBe(1)
  })
})
