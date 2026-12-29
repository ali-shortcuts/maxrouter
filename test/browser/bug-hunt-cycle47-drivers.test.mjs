// Bug hunt cycle 47 regressions (H46-1/H46-2/H46-6):
// H46-1: Arena fresh-turn completion (expectedAnswers 0, vacuous
// history) served a foreign thread's completed answer with no
// dispatch-bound evidence: no busy seen, no composer-clear against
// the exact baseline, no prompt echo, no path/conversation pin.
// H46-2: isolated sendChat fresh/empty-history completion had the
// same hole: a foreign completed answer (explicit done marker, or
// busy in the foreign thread) was served as this turn's reply.
// Serving a vacuous-history answer now needs positive evidence
// bound to this dispatch (busy or composer-clear sampled against
// the baseline thread/composer, streaming growth, the exact prompt
// echo newly visible outside the candidate, or a path/conversation
// pin); otherwise it fails dispatched conflict-thread-unproven
// with do-not-resend guidance, never the foreign answer.
// H46-6: ui Enter recovery after a proven not-dispatched click
// never re-proved the model, so drift during the not-dispatched
// proof window sent the turn on the wrong model. Enter recovery
// now re-proves the model first and refuses not-dispatched exact.
// Synthetic fake surfaces only; no website traffic, no live claim.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { sendChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const rejects = async (promise) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error).not.toBeNull()
  return error
}
const PROMPT = "cycle47 unique prompt text"

// ---- Arena fake surface (cycle44 shape, identity fields live) ----
const MODEL_A = "claude-fixture-1"
function arenaPage({ onSend = null, onPoll = null } = {}) {
  const state = { composerValue: "", answers: [],
    composerName: "Ask anything...", sends: 0, postPolls: 0,
    composerKey: "composer-1", urlKey: "url-1", path: "/text",
    generating: false, promptEcho: { exact: 0, body: 0 },
    answerActions: true }
  const snapshot = () => {
    if (state.sends > 0) {
      state.postPolls++
      onPoll?.(state, state.postPolls)
    }
    return {
      path: state.path,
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
        actions: { like: state.answerActions,
          dislike: state.answerActions, copy: state.answerActions } })),
      generatingText: state.generating,
      stop: { count: state.generating ? 1 : 0,
        enabled: state.generating },
      termsDialog: false, loginCount: 0,
      errorCount: 0, errorTexts: [],
      composerKey: state.composerKey, urlKey: state.urlKey,
      promptEcho: state.promptEcho,
      quotaGate: null, mentions: [], battleMode: false,
      picker: null, modeOptions: [], modalityOptions: []
    }
  }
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
    prompt: PROMPT, expectedAnswers: 0, section: "text",
    timeoutMs: 15_000, ...extra })
const foreignArena = (s, draft = "") => {
  s.answers.push({ text: "foreign thread answer", modelLabel: MODEL_A })
  s.composerName = "Ask followup..."
  s.composerValue = draft
  s.composerKey = "composer-2"
  s.urlKey = "url-2"
  s.path = "/c/foreign"
}

describe("H46-1 Arena fresh-turn foreign answer", () => {
  test("foreign completed answer, composer replaced, path moved, no busy/echo: conflict, never served", async () => {
    const { page, state } = arenaPage({ onSend: (s) => foreignArena(s) })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(1)
  })

  test("foreign answer beside a different draft in the foreign composer: conflict, never served", async () => {
    const { page, state } = arenaPage({
      onSend: (s) => foreignArena(s, "someone else draft") })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(state.sends).toBe(1)
  })

  test("answer quoting the prompt earns no echo: counts unchanged, foreign shape still conflict", async () => {
    const { page } = arenaPage({ onSend: (s) => {
      foreignArena(s)
      s.answers[0].text = `${PROMPT}\nforeign quoting answer`
      // The in-page echo scan excludes the candidate subtree, so a
      // quoting answer leaves the echo counts at baseline.
      s.promptEcho = { exact: 0, body: 0 }
    } })
    const error = await rejects(arenaSend(page))
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })

  test("healthy fast completion, same composer cleared, path pinned: returns", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.composerValue = ""
      s.answers.push({ text: "Real answer", modelLabel: MODEL_A })
      s.composerName = "Ask followup..."
    } })
    expect(await arenaSend(page)).toBe("Real answer")
    expect(state.sends).toBe(1)
  })

  test("busy bound to the baseline composer, then conversation path lands: returns", async () => {
    const { page } = arenaPage({
      onSend: (s) => {
        s.composerValue = ""
        s.generating = true
        s.composerName = "Ask followup..."
      },
      onPoll: (s, poll) => {
        if (poll >= 2) {
          s.generating = false
          s.path = "/c/ours"
          s.urlKey = "url-ours"
          if (!s.answers.length)
            s.answers.push({ text: "Busy-bound answer",
              modelLabel: MODEL_A })
        }
      } })
    expect(await arenaSend(page)).toBe("Busy-bound answer")
  })

  test("prompt echo newly visible carries a composer remount + path move: returns", async () => {
    // H52-2: the echo must first be sampled beside dispatch
    // identity; echo alone beside a foreign composer+path no
    // longer serves (see bug-hunt-cycle53-arena). Here the echo
    // lands beside the baseline identity, then the composer
    // remounts and the conversation path moves.
    const { page } = arenaPage({
      onSend: (s) => {
        s.composerValue = ""
        s.promptEcho = { exact: 1, body: 1 }
        s.answers.push({ text: "Echo-bound answer", modelLabel: MODEL_A })
        s.composerName = "Ask followup..."
      },
      onPoll: (s, poll) => {
        if (poll >= 2) {
          s.composerKey = "composer-2"
          s.urlKey = "url-ours"
          s.path = "/c/ours"
        }
      } })
    expect(await arenaSend(page)).toBe("Echo-bound answer")
  })

  test("streaming growth beside the baseline composer carries a path move + follow-up draft: returns", async () => {
    const { page } = arenaPage({
      onSend: (s) => {
        s.composerValue = "next question"
        s.composerName = "Ask followup..."
        s.answerActions = false
        s.answers.push({ text: "par", modelLabel: MODEL_A })
      },
      onPoll: (s, poll) => {
        if (poll >= 2) {
          s.path = "/c/ours"
          s.urlKey = "url-ours"
          s.answerActions = true
          s.answers[0].text = "partial answer, now complete"
        }
      } })
    expect(await arenaSend(page)).toBe("partial answer, now complete")
  })
})

// ---- ui sendChat fake surface (send-chat shape, identity live) ----
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }
function uiPage({ onSend = null, sendClickError = null,
  enterSubmits = false, modelDriftAfterClickMs = null } = {}) {
  const state = { composerValue: "", answers: [], sent: 0,
    submitted: 0, enterPresses: 0, url: "https://gemmaai.online/chat",
    echo: { exact: 0, body: 0 }, busyUntil: 0, answerAt: 0,
    pendingAnswer: null, modelLabel: "Model A", clickAt: 0 }
  const node = () => {
    const el = {
      isContentEditable: false, innerText: "", readOnly: false,
      parentElement: null,
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0,
        bottom: 20, width: 100, height: 20 }),
      getAttribute: () => null,
      matches: () => false
    }
    Object.defineProperty(el, "value", {
      get: () => state.composerValue,
      set: (value) => { state.composerValue = value } })
    return el
  }
  state.composerNode = node()
  const visibleAnswers = () =>
    state.pendingAnswer && Date.now() >= state.answerAt
      ? [state.pendingAnswer] : state.answers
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
      evaluate: async (fn, arg) =>
        fn.toString().includes("activeElement")
          ? true : fn(state.composerNode, arg),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => visibleAnswers().length,
      nth: (index) => control({
        innerText: async () => visibleAnswers()[index],
        locator: () => control({ count: async () => 1 })
      }),
      evaluateAll: async (fn) =>
        fn(visibleAnswers().map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => state.url,
    keyboard: { press: async (key) => {
      if (key !== "Enter") return
      state.enterPresses++
      if (enterSubmits) {
        state.sent++
        state.composerValue = ""
        state.answers.push("enter answer")
      }
    } },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
        : arg && typeof arg === "object" && arg.maxrouterPromptEcho
          ? state.echo
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.error)
        return control({ count: async () => 0 })
      if (selector === SELECTORS.busy)
        return control({ evaluateAll: async (fn) => fn(
          Date.now() < state.busyUntil
            ? [{ matches: () => false, getAttribute: () => null,
                parentElement: null, getRootNode: () => ({}) }]
            : []) })
      if (selector === SELECTORS.composer)
        return control({
          fill: async (text) => { state.composerValue = text } })
      if (selector === "#t")
        return control({
          innerText: async () => modelDriftAfterClickMs
            && state.clickAt
            && Date.now() - state.clickAt >= modelDriftAfterClickMs
            ? "Model B" : state.modelLabel,
          evaluate: async (fn, arg) => fn(node(), arg)
        })
      if (selector === ".opt")
        return control({ count: async () => 0 })
      if (selector === SELECTORS.send
        || selector.startsWith("[data-maxrouter-send="))
        return control({
          click: async (options) => {
            if (options?.trial) return
            state.clickAt = Date.now()
            if (sendClickError) throw sendClickError
            state.sent++
            if (onSend) onSend(state, node)
            else {
              state.composerValue = ""
              state.answers.push("OK")
            }
          }
        })
      return control()
    }
  }
  return { page, state }
}
const site = siteById("gemma")
const uiSend = (page, state, extra = {}) =>
  sendChat(page, site, SELECTORS, { prompt: PROMPT,
    timeoutMs: 15_000, onSubmit: () => { state.submitted++ }, ...extra })
const foreignUi = (s, node, draft = "") => {
  s.answers.push("foreign thread answer")
  s.composerValue = draft
  s.composerNode = node()
  s.url = "https://gemmaai.online/chat/foreign"
}

describe("H46-2 ui fresh/empty-history foreign answer", () => {
  test("foreign completed answer with done marker, composer replaced, url moved, no busy/echo: conflict, never served", async () => {
    const { page, state } = uiPage({
      onSend: (s, node) => foreignUi(s, node) })
    const error = await rejects(uiSend(page, state))
    expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).not.toBe(true)
    expect(error.message).toMatch(/do not resend/i)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sent).toBe(1)
  })

  test("busy in the foreign thread earns nothing: conflict, never served", async () => {
    const { page, state } = uiPage({ onSend: (s, node) => {
      s.composerNode = node()
      s.url = "https://gemmaai.online/chat/foreign"
      s.composerValue = ""
      s.busyUntil = Date.now() + 700
      s.pendingAnswer = "foreign busy answer"
      s.answerAt = Date.now() + 700
    } })
    const error = await rejects(uiSend(page, state))
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).not.toBe(true)
    expect(state.sent).toBe(1)
  })

  test("healthy fast completion, composer cleared, url pinned: returns", async () => {
    const { page, state } = uiPage()
    expect(await uiSend(page, state)).toBe("OK")
    expect(state.sent).toBe(1)
  })

  test("busy bound to the baseline composer, then url moves to the conversation: returns", async () => {
    const { page, state } = uiPage({ onSend: (s) => {
      s.composerValue = ""
      s.url = "https://gemmaai.online/chat/ours"
      s.busyUntil = Date.now() + 700
      s.pendingAnswer = "busy-bound answer"
      s.answerAt = Date.now() + 700
    } })
    expect(await uiSend(page, state)).toBe("busy-bound answer")
    expect(state.sent).toBe(1)
  })

  test("prompt echo landing before the answer carries a composer remount + url move: returns", async () => {
    // Cycle 53 H52-2: echo first seen beside the already-landed
    // answer is static (a foreign thread carries its own bubble
    // + answer) and no longer serves; the genuine remount shape
    // is the bubble landing while the count is still baseline,
    // the answer following it.
    const { page, state } = uiPage({ onSend: (s, node) => {
      s.composerValue = ""
      s.composerNode = node()
      s.url = "https://gemmaai.online/chat/ours"
      s.echo = { exact: 1, body: 1 }
      s.pendingAnswer = "echo-bound answer"
      s.answerAt = Date.now() + 600
    } })
    expect(await uiSend(page, state)).toBe("echo-bound answer")
    expect(state.sent).toBe(1)
  })
})

describe("H46-6 ui Enter recovery model drift", () => {
  test("model drifts during the not-dispatched proof window: exact not-dispatched refusal, Enter never pressed", async () => {
    const timeout = new Error("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - attempting click action\n  - waiting for element to be visible, enabled and stable")
    timeout.name = "TimeoutError"
    const { page, state } = uiPage({ sendClickError: timeout,
      enterSubmits: true, modelDriftAfterClickMs: 400 })
    const selectors = { ...SELECTORS, modelTrigger: "#t",
      modelOptions: ".opt", modelIdAttribute: "text" }
    const error = await rejects(sendChat(page, site, selectors, {
      prompt: PROMPT, timeoutMs: 15_000,
      expectedModel: { value: "Model A", name: "Model A" },
      onSubmit: () => { state.submitted++ } }))
    expect(error.message).toContain("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-model-unproven")
    expect(error.notDispatched).toBe(true)
    expect(error.message).toMatch(/nothing was dispatched/i)
    expect(state.enterPresses).toBe(0)
    expect(state.sent).toBe(0)
  })

  test("model still proven at Enter recovery: Enter dispatches exactly once", async () => {
    const timeout = new Error("locator.click: Timeout 5000ms exceeded.\nCall log:\n  - attempting click action\n  - waiting for element to be visible, enabled and stable")
    timeout.name = "TimeoutError"
    const { page, state } = uiPage({ sendClickError: timeout,
      enterSubmits: true })
    const selectors = { ...SELECTORS, modelTrigger: "#t",
      modelOptions: ".opt", modelIdAttribute: "text" }
    const text = await sendChat(page, site, selectors, {
      prompt: PROMPT, timeoutMs: 15_000,
      expectedModel: { value: "Model A", name: "Model A" },
      onSubmit: () => { state.submitted++ } })
    expect(text).toBe("enter answer")
    expect(state.enterPresses).toBe(1)
    expect(state.sent).toBe(1)
  })
})
