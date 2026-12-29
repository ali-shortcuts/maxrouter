// Bug hunt cycle 73 Arena regressions (H72-3, H72-4):
// H72-3: a continuation answer was served with no dispatch-bound
// evidence at all — matching history/attribution and a cleared
// composer beside both identity pins let a foreign/manual answer
// landing in the proven thread pass as this turn. Continuations
// now earn evidence only from busy/streaming beside both pins or
// a prompt echo newly visible after dispatch (composer-clear is
// fresh-turn evidence only); without it the answer fails
// dispatched conflict-thread-unproven, never served, never resent.
// H72-4: an abort during the challenge pause or the post-dispatch
// completion wait was swallowed by the snapshot catch-to-null (and
// a signal-blind delay), hanging to the deadline/challenge pool
// and flattening precise snapshot verdicts (abort, origin
// mismatch) into a generic uncertain/captcha error with no stage
// or next step. Aborts and origin drift now surface promptly with
// exact code/innerStage/nextStep and dispatched truth; only a
// transient snapshot read failure retries inside the bound, and
// its bounded code/stage rides the eventual deadline verdict.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const PROMPT = "hello world prompt"
const PRIOR = { text: "prior answer", modelLabel: "GPT-5",
  actions: { like: true, dislike: true, copy: true, retry: false } }
const landed = (text) => ({ text, modelLabel: "GPT-5",
  actions: { like: true, dislike: true, copy: true, retry: false } })

// Fake continuation surface. `polls` scripts the post-dispatch
// completion snapshots (1-based); each entry may set answers,
// generating, echo, or throw. Preparation snapshots are static.
function arenaPage({ polls = [], challenge = false,
  onChallengeProbe = null } = {}) {
  const state = { phase: "pre", clicks: 0, fills: 0, poll: 0,
    challenge, url: "https://arena.ai/c/1" }
  const snap = (over = {}) => structuredClone({
    path: "/c/1",
    mode: { count: 1, current: "Chat", nameKind: "mode" },
    modality: { count: 1, current: "Text" },
    modelTrigger: { count: 1 },
    composer: { count: 1, name: "Ask followup",
      value: state.phase === "filled" ? PROMPT : "",
      editable: true, attachmentCount: 0, attachmentKinds: [] },
    send: state.phase === "filled"
      ? { count: 1, enabled: true } : { count: 0, enabled: false },
    newChat: { count: 1, kind: "button" },
    answers: [PRIOR], answersAmbiguous: 0, generatingText: false,
    stop: { count: 0, enabled: false }, termsDialog: false,
    loginCount: 0, errorCount: 0, errorTexts: [],
    composerKey: "k1", urlKey: "u1",
    promptEcho: { exact: 0, body: 0 }, quotaGate: null,
    mentions: [], battleMode: false, picker: null,
    modeOptions: [], modalityOptions: [], ...over
  })
  const page = {
    url: () => state.url, isClosed: () => false,
    keyboard: { press: async () => {} },
    async evaluate(_fn, arg) {
      if (typeof arg === "string") {
        onChallengeProbe?.(state)
        return state.challenge
      }
      const { action } = arg
      if (action === "snapshot") {
        if (state.phase !== "dispatched") return snap()
        state.poll++
        const scripted = polls[Math.min(state.poll, polls.length) - 1]
          ?? {}
        if (scripted.throw) throw scripted.throw
        if (scripted.challenge !== undefined)
          state.challenge = scripted.challenge
        return snap({
          ...(scripted.answers
            ? { answers: scripted.answers } : {}),
          ...(scripted.generating
            ? { generatingText: true,
                stop: { count: 1, enabled: true } } : {}),
          ...(scripted.echo
            ? { promptEcho: { exact: scripted.echo,
                body: scripted.echo } } : {})
        })
      }
      if (action === "fillComposer") {
        state.phase = "filled"; state.fills++
        return { ok: true, what: action, count: 1, value: PROMPT }
      }
      if (action === "clickSend") {
        state.phase = "dispatched"; state.clicks++
        return { ok: true, what: action, count: 1 }
      }
      return { ok: true, what: action, count: 1 }
    }
  }
  return { page, state }
}
const send = (page, options = {}) =>
  createArenaCandidateDriver().sendTurn(page, {
    prompt: PROMPT, expectedAnswers: 1,
    expectedModel: { name: "GPT-5" }, timeoutMs: 10_000, ...options })

describe("H72-3 continuation dispatch-bound evidence", () => {
  test("foreign/manual answer, no busy/echo/streaming: refused unproven", async () => {
    const { page, state } = arenaPage({
      polls: [{ answers: [PRIOR, landed("FOREIGN-MANUAL-ANSWER")] }]
    })
    const error = await rejects(send(page))
    expect(state.clicks).toBe(1)
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/continuation answer landed without dispatch-bound evidence/)
    expect(error.nextStep).toMatch(/do not resend/i)
  })

  test("genuine continuation: busy beside both pins, then answer", async () => {
    const { page } = arenaPage({
      polls: [
        { generating: true },
        { answers: [PRIOR, landed("genuine answer")] }
      ]
    })
    expect(await send(page)).toBe("genuine answer")
  })

  test("genuine continuation: prompt echo newly visible, no busy sampled", async () => {
    const { page } = arenaPage({
      polls: [{ answers: [PRIOR, landed("echo answer")], echo: 1 }]
    })
    expect(await send(page)).toBe("echo answer")
  })

  test("genuine continuation: streaming growth beside both pins", async () => {
    const { page } = arenaPage({
      polls: [
        { answers: [PRIOR, landed("Part")] },
        { answers: [PRIOR, landed("Partial answer")] }
      ]
    })
    expect(await send(page)).toBe("Partial answer")
  })

  test("busy beside a moved path with no echo earns nothing", async () => {
    const { page, state } = arenaPage({
      polls: [
        { generating: true },
        { answers: [PRIOR, landed("foreign answer")] }
      ]
    })
    // Path pin breaks after dispatch: same composer element in a
    // foreign thread. History still matches, so only the missing
    // dispatch-bound evidence can refuse this answer.
    const inner = page.evaluate.bind(page)
    page.evaluate = async (fn, arg) => {
      const result = await inner(fn, arg)
      if (state.phase === "dispatched" && arg?.action === "snapshot") {
        result.path = "/c/foreign"
        result.urlKey = "u-foreign"
      }
      return result
    }
    const error = await rejects(send(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })
})

describe("H72-4 abort / precise snapshot verdicts", () => {
  test("abort during pre-dispatch challenge pause: prompt gate-challenge verdict", async () => {
    const controller = new AbortController()
    const { page, state } = arenaPage({ challenge: true })
    const started = Date.now()
    const pending = send(page, { signal: controller.signal,
      captchaPause: true, timeoutMs: 8_000, captchaWaitMs: 8_000,
      onChallenge: (active) => {
        if (active) setTimeout(() => controller.abort(), 50)
      } })
    const error = await rejects(pending)
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(state.clicks).toBe(0)
    expect(error.code).toBe("BROWSER_CANCELLED")
    expect(error.innerStage).toBe("gate-challenge")
    expect(error.notDispatched).toBe(true)
    expect(error.challengeWaiting).toBe(true)
    expect(error.nextStep).toMatch(/solve the challenge/i)
    expect(error.nextStep).toMatch(/nothing was dispatched/i)
  })

  test("abort during post-dispatch challenge pause: dispatched, never resent", async () => {
    const controller = new AbortController()
    const { page, state } = arenaPage({
      polls: [{ challenge: true }]
    })
    const started = Date.now()
    const pending = send(page, { signal: controller.signal,
      captchaPause: true, timeoutMs: 8_000, captchaWaitMs: 8_000,
      onChallenge: (active) => {
        if (active) setTimeout(() => controller.abort(), 50)
      } })
    const error = await rejects(pending)
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(state.clicks).toBe(1)
    expect(error.code).toBe("BROWSER_CANCELLED")
    expect(error.innerStage).toBe("gate-challenge")
    expect(error.notDispatched).toBe(false)
    expect(error.challengeWaiting).toBe(true)
    expect(error.nextStep).toMatch(/do not resend/i)
  })

  test("abort in post-dispatch completion wait: prompt uncertain verdict", async () => {
    const controller = new AbortController()
    const { page, state } = arenaPage({ polls: [{}] })
    const started = Date.now()
    const pending = send(page, { signal: controller.signal,
      timeoutMs: 8_000,
      onDispatch: () => setTimeout(() => controller.abort(), 50) })
    const error = await rejects(pending)
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(state.clicks).toBe(1)
    expect(error.code).toBe("BROWSER_CANCELLED")
    expect(["arena-uncertain-turn", "turn-snapshot"])
      .toContain(error.innerStage)
    expect(error.notDispatched).toBe(false)
    expect(error.message).not.toMatch(/nothing was dispatched/i)
    expect(error.nextStep).toMatch(/do not resend/i)
  })

  test("origin drift post-dispatch surfaces precisely, not at deadline", async () => {
    const { page, state } = arenaPage({ polls: [{}] })
    const started = Date.now()
    const error = await rejects(send(page, { timeoutMs: 8_000,
      onDispatch: () => { state.url = "https://example.com/" } }))
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(state.clicks).toBe(1)
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
  })

  test("origin drift during challenge pause surfaces precisely", async () => {
    const { page, state } = arenaPage({ challenge: true })
    const started = Date.now()
    const error = await rejects(send(page, { captchaPause: true,
      timeoutMs: 8_000, captchaWaitMs: 8_000,
      onChallenge: (active) => {
        if (active) state.url = "https://example.com/"
      } }))
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(state.clicks).toBe(0)
    expect(error.innerStage).toBe("origin-mismatch")
    expect(error.notDispatched).toBe(true)
  })

  test("transient snapshot failures retry inside the bound", async () => {
    const transient = new Error("evaluate context destroyed")
    const { page } = arenaPage({
      polls: [
        { throw: transient },
        { throw: transient },
        { generating: true },
        { answers: [PRIOR, landed("recovered answer")], echo: 1 }
      ]
    })
    expect(await send(page)).toBe("recovered answer")
  })

  test("unreadable outcome to deadline names the last snapshot failure", async () => {
    const stuck = new Error("BROWSER_UI_TIMEOUT: evaluate cap")
    stuck.code = "BROWSER_UI_TIMEOUT"
    stuck.innerStage = "turn-snapshot"
    const { page, state } = arenaPage({
      polls: [{ throw: stuck }]
    })
    const error = await rejects(send(page, { timeoutMs: 3_000 }))
    expect(state.clicks).toBe(1)
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("turn-snapshot")
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/BROWSER_UI_TIMEOUT at turn-snapshot/)
    expect(error.nextStep).toMatch(/do not resend/i)
    await sleep(0)
  })
})
