// Bug hunt cycle 53 Arena regressions (H52-1..H52-4):
// H52-1: the foreign-draft guard read the composer once, before
// model selection/validation; a user draft typed in that window was
// silently overwritten by fillComposer and the prompt sent. The
// draft state is now re-proved immediately before fill (and
// atomically inside the fill evaluate) and a foreign draft refuses
// not-dispatched at composer-draft, untouched.
// H52-2: fresh-turn serving evidence was not dispatch-bound: a
// prompt echo alone (foreign composer + foreign path) served a
// foreign thread's answer, and a static empty composer beside a
// reused composer element (path moved) earned evidence. Serving
// now needs echo sampled beside dispatch identity (against a
// baseline refreshed immediately before the click), sampled
// busy->clear/streaming beside identity, or composer-clear with
// both identity pins; otherwise dispatched
// BROWSER_CONVERSATION_CONFLICT / conflict-thread-unproven.
// H52-3: the post-click Terms branch stamped notDispatched from a
// retained draft alone, without checking prompt-echo/answer
// evidence; with echo evidence present that invited a duplicate
// resend. Echo/evidence now makes it uncertain do-not-resend.
// H52-4: answer extraction removed every link (dropping citation
// link text) and walked hidden/script/style text into the served
// answer. Link text is kept; hidden/script/style/noscript/template
// and aria-hidden subtrees are excluded.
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
const PROMPT = "cycle53 unique prompt text"
const MODEL_A = "claude-fixture-1"

function arenaPage({ onSend = null, onPoll = null,
  onSnapshot = null } = {}) {
  const state = { composerValue: "", answers: [],
    composerName: "Ask anything...", sends: 0, fills: 0,
    snapshots: 0, postPolls: 0,
    composerKey: "composer-1", urlKey: "url-1", path: "/text",
    generating: false, termsDialog: false,
    promptEcho: { exact: 0, body: 0 } }
  const snapshot = () => {
    state.snapshots++
    onSnapshot?.(state, state.snapshots)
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
        actions: { like: true, dislike: true, copy: true } })),
      generatingText: state.generating,
      stop: { count: state.generating ? 1 : 0,
        enabled: state.generating },
      termsDialog: state.termsDialog, loginCount: 0,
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
          state.fills++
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
const landAnswer = (s, text = "Real answer") => {
  s.answers.push({ text, modelLabel: MODEL_A })
  s.composerName = "Ask followup..."
}

describe("H52-1 Arena draft guard re-proved before fill", () => {
  test("foreign draft typed after the first guard: refused untouched, zero fill/send", async () => {
    // Snapshots 1-3: section ensure + the first draft guard (empty).
    // From snapshot 4 (validation, after the guard) the user has
    // typed their own draft; fill must never overwrite it.
    const { page, state } = arenaPage({
      onSnapshot: (s, count) => {
        if (count >= 4 && s.sends === 0 && s.fills === 0)
          s.composerValue = "my own unsent draft"
      },
      onSend: (s) => { s.composerValue = ""; landAnswer(s) }
    })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_PREFLIGHT_COMPOSER_NOT_EMPTY")
    expect(error.innerStage).toBe("composer-draft")
    expect(error.notDispatched).toBe(true)
    expect(error.nextStep).toMatch(/draft/i)
    expect(state.composerValue).toBe("my own unsent draft")
    expect(state.fills).toBe(0)
    expect(state.sends).toBe(0)
  })

  test("expected draft still in composer at fill time: turn proceeds", async () => {
    const { page, state } = arenaPage({
      onSnapshot: (s, count) => {
        if (count >= 4 && s.sends === 0 && s.fills === 0)
          s.composerValue = "our proven retained draft"
      },
      onSend: (s) => { s.composerValue = ""; landAnswer(s) }
    })
    expect(await arenaSend(page,
      { expectedDrafts: ["our proven retained draft"] }))
      .toBe("Real answer")
    expect(state.sends).toBe(1)
  })
})

describe("H52-2 Arena fresh-turn dispatch-bound evidence", () => {
  test("echo alone beside foreign composer+path: conflict, never served", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      // Foreign thread that happens to contain the exact prompt as
      // its user bubble, with a completed answer; neither dispatch
      // identity pin is present and no busy/streaming was sampled.
      s.composerValue = ""
      s.composerKey = "composer-2"
      s.urlKey = "url-2"
      s.path = "/c/foreign"
      s.promptEcho = { exact: 1, body: 1 }
      landAnswer(s, "foreign thread answer")
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(1)
  })

  test("static empty composer beside reused element, path moved: conflict, never served", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      // SPA reuses the composer element across threads; the foreign
      // thread's composer is statically empty and its answer is
      // already complete. No busy, echo or streaming was sampled.
      s.composerValue = ""
      s.urlKey = "url-2"
      s.path = "/c/foreign"
      landAnswer(s, "foreign thread answer")
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
    expect(error.nextStep).toMatch(/do not resend/i)
    expect(state.sends).toBe(1)
  })

  test("echo appearing before dispatch earns nothing after it", async () => {
    // The prompt text appears on the page during preparation
    // (before the click); the baseline refreshed at the dispatch
    // boundary must discount it, so a foreign answer landing
    // beside foreign identity is still unproven.
    const { page } = arenaPage({
      onSnapshot: (s, count) => {
        if (count >= 4 && s.sends === 0)
          s.promptEcho = { exact: 1, body: 1 }
      },
      onSend: (s) => {
        s.composerValue = ""
        s.composerKey = "composer-2"
        s.urlKey = "url-2"
        s.path = "/c/foreign"
        landAnswer(s, "foreign thread answer")
      }
    })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_CONVERSATION_CONFLICT")
    expect(error.innerStage).toBe("conflict-thread-unproven")
    expect(error.notDispatched).toBe(false)
  })

  test("echo sampled beside identity, then remount+path move: returns", async () => {
    const { page } = arenaPage({
      onSend: (s) => {
        s.composerValue = ""
        s.promptEcho = { exact: 1, body: 1 }
        landAnswer(s, "Echo-bound answer")
      },
      onPoll: (s, poll) => {
        if (poll >= 2) {
          s.composerKey = "composer-2"
          s.urlKey = "url-ours"
          s.path = "/c/ours"
        }
      }
    })
    expect(await arenaSend(page)).toBe("Echo-bound answer")
  })

  test("busy sampled beside identity then clear, path lands: returns", async () => {
    const { page } = arenaPage({
      onSend: (s) => {
        s.composerValue = ""
        s.generating = true
        s.composerName = "Ask followup..."
      },
      onPoll: (s, poll) => {
        if (poll >= 2) {
          s.generating = false
          s.urlKey = "url-ours"
          s.path = "/c/ours"
          if (!s.answers.length) landAnswer(s, "Busy-bound answer")
        }
      }
    })
    expect(await arenaSend(page)).toBe("Busy-bound answer")
  })

  test("healthy fast completion, both identity pins, composer cleared: returns", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.composerValue = ""
      landAnswer(s)
    } })
    expect(await arenaSend(page)).toBe("Real answer")
    expect(state.sends).toBe(1)
  })
})

describe("H52-3 Arena post-click Terms verdict", () => {
  test("Terms + retained draft + prompt echo: uncertain, never notDispatched", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      // The user bubble rendered (echo newly visible) so the turn
      // may already be delivered, while the draft text still shows
      // and the Terms dialog is up.
      s.termsDialog = true
      s.promptEcho = { exact: 1, body: 1 }
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.notDispatched).toBe(false)
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.nextStep).toMatch(/do not resend|must not be resent/i)
    expect(state.sends).toBe(1)
  })

  test("Terms + retained draft, no echo/busy/answer: still proven not-dispatched", async () => {
    const { page, state } = arenaPage({ onSend: (s) => {
      s.termsDialog = true
    } })
    const error = await rejects(arenaSend(page))
    expect(error.code).toBe("ARENA_TERMS_HUMAN_CHOICE_REQUIRED")
    expect(error.innerStage).toBe("gate-terms")
    expect(error.notDispatched).toBe(true)
    expect(error.humanChoiceRequired).toBe(true)
    expect(error.nextStep).toMatch(/Terms/i)
    expect(state.sends).toBe(1)
    expect(state.composerValue).toBe(PROMPT)
  })
})

// ---- H52-4: real in-page extraction against a minimal DOM shim ----
class El {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase()
    this.nodeType = 1
    this.attrs = new Map(Object.entries(attrs))
    this.children = []
    this.parentElement = null
    this.style = attrs.style ?? {}
    this.value = attrs.value ?? ""
    this.disabled = false
    this.readOnly = false
    this.isContentEditable = false
    this.hidden = attrs.hidden === true
    this.scrollTop = 0
    this.scrollHeight = 0
    this.clientHeight = 0
    this.ownText = text
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  hasAttribute(name) { return this.attrs.has(name) }
  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
    return this
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children =
        this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  get childNodes() {
    const nodes = []
    if (this.ownText)
      nodes.push({ nodeType: 3, textContent: this.ownText })
    return [...nodes, ...this.children]
  }
  get textContent() {
    return this.ownText
      + this.children.map((c) => c.textContent).join("")
  }
  set textContent(value) { this.ownText = String(value); this.children = [] }
  get innerText() { return this.textContent }
  contains(el) {
    for (let node = el; node; node = node.parentElement)
      if (node === this) return true
    return false
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement)
      if (selector === "label" && node.tagName === "LABEL") return node
    return null
  }
  querySelectorAll(selector) {
    const found = []
    const walk = (node) => {
      for (const child of node.children) {
        if (selector === "*" || child.tagName === selector.toUpperCase())
          found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  cloneNode(deep) {
    const copy = new El(this.tagName,
      { ...Object.fromEntries(this.attrs), style: { ...this.style },
        hidden: this.hidden }, this.ownText)
    copy.value = this.value
    if (deep) copy.append(...this.children.map((c) => c.cloneNode(true)))
    return copy
  }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { width: 100, height: 20, left: 0, right: 100,
      top: 0, bottom: 20 }
  }
}

describe("H52-4 Arena answer extraction", () => {
  test("link text kept; hidden/script/style/aria-hidden text excluded", async () => {
    const body = new El("body")
    const answer = new El("div")
    const para = new El("p", {}, "See ")
    para.append(new El("a", { href: "https://example.com/docs" },
      "the official docs"))
    para.append(new El("span", {}, " for details."))
    answer.append(para)
    answer.append(new El("script", {}, "scriptSecret()"))
    answer.append(new El("style", {}, ".x{color:red}"))
    answer.append(new El("div", { hidden: true }, "hidden draft text"))
    answer.append(new El("div",
      { style: { display: "none" } }, "display none text"))
    answer.append(new El("div",
      { "aria-hidden": "true" }, "aria hidden text"))
    for (const name of ["Like", "Dislike", "Copy"])
      answer.append(new El("button", { "aria-label": name }, name))
    body.append(answer)
    const document = {
      body,
      querySelectorAll: (selector) =>
        body.querySelectorAll(selector === "body *" ? "*" : selector),
      querySelector: () => null,
      getElementById: () => null
    }
    const saved = { document: globalThis.document,
      location: globalThis.location,
      getComputedStyle: globalThis.getComputedStyle }
    globalThis.document = document
    globalThis.location = { pathname: "/text",
      href: "https://arena.ai/text" }
    globalThis.getComputedStyle = (el) => ({
      display: el.style?.display ?? "block",
      visibility: el.style?.visibility ?? "visible",
      opacity: el.style?.opacity ?? "1",
      position: "static", overflow: "visible",
      overflowX: "visible", overflowY: "visible",
      pointerEvents: "auto"
    })
    try {
      const page = {
        isClosed: () => false,
        url: () => "https://arena.ai/text",
        keyboard: { press: async () => {} },
        evaluate: async (fn, arg) =>
          arg && typeof arg === "object" && arg.action
            ? fn(arg) : false
      }
      const snap = await createArenaCandidateDriver().snapshot(page)
      expect(snap.answers.length).toBe(1)
      expect(snap.answers[0].text).toContain("the official docs")
      expect(snap.answers[0].text).toContain("for details.")
      expect(snap.answers[0].text).not.toContain("scriptSecret")
      expect(snap.answers[0].text).not.toContain("color:red")
      expect(snap.answers[0].text).not.toContain("hidden draft text")
      expect(snap.answers[0].text).not.toContain("display none text")
      expect(snap.answers[0].text).not.toContain("aria hidden text")
      expect(snap.answers[0].text).not.toContain("Like")
    } finally {
      globalThis.document = saved.document
      globalThis.location = saved.location
      globalThis.getComputedStyle = saved.getComputedStyle
    }
  })
})
