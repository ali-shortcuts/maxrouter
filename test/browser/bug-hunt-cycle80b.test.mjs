// Bug hunt cycle 80b regression (arena lifecycle + ui fresh-chat):
// H79-2 Arena Terms dialog over a generating/error/completed shape
// laundered the turn into resendable not-dispatched (draft retained
// + no assistant increment was the whole proof), so the paused-terms
// checkpoint could resume as dispatch-once after a turn that may
// already have dispatched. Terms pre-dispatch proof is now the
// strict gate shape: no increment, draft retained, no busy, no
// error, no completion shape; anything else is uncertain,
// reconcile-only, do-not-resend.
// H79-3 freshChat empty proof ignored user-only conversations:
// assistant count 0 + empty composer + not busy declared an existing
// user-only thread fresh, so the next send would append to foreign
// history. The settle proof now also requires zero visible user
// turns (strong structural shapes / reviewed selectors.user;
// turn-pair already counts user turns). The generic shape scan is
// negative evidence (positive count blocks; unprovable proves
// nothing, attachment-scan precedent), while an unreadable
// reviewed selectors.user count fails closed. Fixture only; no
// website traffic.
import { describe, expect, test as bunTest } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { evaluateArenaLifecycle, evaluateArenaResume }
  from "../../src/browser/arena-lifecycle.mjs"
import { countVisibleUserTurns, freshChat }
  from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const arenaBase = {
  assistantBefore: 0, assistantCount: 0, dispatchState: "not-dispatched",
  termsDialog: true, generatingText: false,
  stopControl: { visible: false, enabled: false, opacityHidden: false },
  answerActions: { like: false, dislike: false, copy: false },
  followUpComposer: false, errorCount: 0, challenge: false,
  login: false, draftRetained: true
}
const arenaObs = (patch = {}) => ({ ...arenaBase, ...patch,
  stopControl: { ...arenaBase.stopControl, ...(patch.stopControl || {}) },
  answerActions: { ...arenaBase.answerActions,
    ...(patch.answerActions || {}) } })

describe("H79-2 Terms gate never launders busy/error/completion", () => {
  test("hunter proof shape: generating + Stop + error is uncertain", () => {
    const verdict = evaluateArenaLifecycle(arenaObs({
      generatingText: true, errorCount: 1,
      stopControl: { visible: true, enabled: true } }))
    expect(verdict).toMatchObject({
      state: "terms-gate", code: "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      dispatchState: "uncertain", innerStage: "gate-terms",
      resumeAction: "reconcile-only",
      nextStep: "do-not-resend-check-site-tab",
      resendAllowed: false, dispatchAllowed: false })
    expect(verdict.reasons[0]).toContain("does not prove pre-dispatch")
    // The checkpoint taken from that verdict cannot resume as the
    // one dispatch-shaped action once the dialog clears.
    const resume = evaluateArenaResume({
      checkpointPhase: verdict.checkpointPhase,
      dispatchState: verdict.dispatchState,
      observation: arenaObs({ termsDialog: false }) })
    expect(resume.resumeAction).toBe("reconcile-only")
    expect(resume.nextStep).toBe("do-not-resend-check-site-tab")
    expect(resume.dispatchAllowed).toBe(false)
  })
  test("each busy/error/completion leg alone defeats pre-dispatch", () => {
    for (const patch of [
      { generatingText: true },
      { stopControl: { visible: true, enabled: true } },
      { errorCount: 1 },
      { answerActions: { like: true, dislike: true, copy: true } },
      { followUpComposer: true },
      { draftRetained: false },
      { assistantCount: 1 }]) {
      const verdict = evaluateArenaLifecycle(arenaObs(patch))
      expect(verdict.state).toBe("terms-gate")
      expect(verdict.dispatchState).toBe("uncertain")
      expect(verdict.resumeAction).toBe("reconcile-only")
      expect(verdict.nextStep).toBe("do-not-resend-check-site-tab")
    }
  })
  test("positive control: clean Terms gate stays not-dispatched", () => {
    const verdict = evaluateArenaLifecycle(arenaObs())
    expect(verdict).toMatchObject({
      state: "terms-gate", dispatchState: "not-dispatched",
      innerStage: "gate-terms", resumeAction: "wait-for-human-choice",
      nextStep: "accept-terms-manually-or-stop" })
    expect(evaluateArenaResume({ checkpointPhase: "paused-terms",
      dispatchState: "not-dispatched",
      observation: arenaObs({ termsDialog: false }) }).resumeAction)
      .toBe("dispatch-once-after-human-choice")
  })
})

const site = siteById("gemma")
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", done: ".done", error: ".err" }

function mockPage({ userTurns = 0, scanUnprovable = false } = {}) {
  const state = { composerValue: "", answers: [], userTurns,
    newChatClicks: 0, navigations: 0,
    url: "https://gemmaai.online/chat" }
  const node = {
    isContentEditable: false, readOnly: false, parentElement: null,
    get innerText() { return state.composerValue },
    getBoundingClientRect: () => ({ left: 0, right: 400, top: 0,
      bottom: 50, width: 400, height: 50 }),
    getAttribute: () => null, matches: () => false,
    contains: () => false
  }
  Object.defineProperty(node, "value", {
    get: () => state.composerValue,
    set: (value) => { state.composerValue = value } })
  globalThis.document = { activeElement: node,
    querySelectorAll: () => [] }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      first: () => locator, nth: () => locator,
      waitFor: async () => {},
      evaluate: async (fn, arg) => fn(node, arg),
      evaluateAll: async (fn) => fn([]), ...extra
    }
    return locator
  }
  const page = {
    url: () => state.url,
    goto: async () => { state.navigations++; return { status: () => 200 } },
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      arg && typeof arg === "object" && arg.maxrouterUserTurn
        ? (scanUnprovable ? false : state.userTurns)
      : arg && typeof arg === "object" && arg.maxrouterAttachment
        ? false
      : arg && typeof arg === "object" && arg.gemmaQuotaGate ? null
      : arg && typeof arg === "object" && arg.token
        ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      : typeof arg === "string" && arg.includes("recaptcha") ? false
      : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector.includes("recaptcha"))
        return control({ count: async () => 0 })
      if (selector === SELECTORS.assistant)
        return control({ count: async () => state.answers.length })
      if (selector === SELECTORS.error || selector === SELECTORS.busy)
        return control({ count: async () => 0,
          evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.newChat)
        return control({ click: async () => {
          // No-op click: stays in the existing conversation.
          state.newChatClicks++
        } })
      return control()
    }
  }
  return { page, state }
}

describe("H79-3 fresh-chat proof sees user-only conversations", () => {
  test("user-only thread is not fresh: exact refusal, no dispatch", async () => {
    const { page, state } = mockPage({ userTurns: 1 })
    const error = await freshChat(page, site, SELECTORS,
      { settleTimeoutMs: 600 }).then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_CHAT_NOT_EMPTY")
    expect(error?.message).toContain("user turn is already")
    expect(error?.innerStage).toBe("new-chat-settle")
    expect(error?.notDispatched).toBe(true)
    expect(error?.nextStep).toContain("open a new chat")
    expect(error?.nextStep).toContain("nothing was dispatched")
    expect(state.newChatClicks).toBe(1)
  })
  test("unprovable generic scan is no evidence, never a brick", async () => {
    const { page, state } = mockPage({ scanUnprovable: true })
    await freshChat(page, site, SELECTORS, { settleTimeoutMs: 2000 })
    expect(state.newChatClicks).toBe(1)
  })
  test("unreadable reviewed selectors.user count fails closed", async () => {
    const { page } = mockPage()
    const base = page.locator
    page.locator = (selector) => selector === ".u"
      ? { filter: () => ({ count: async () => null }) }
      : base(selector)
    const error = await freshChat(page, site,
      { ...SELECTORS, user: ".u" }, { settleTimeoutMs: 600 })
      .then(() => null, (caught) => caught)
    expect(error?.message).toContain("BROWSER_CHAT_NOT_EMPTY")
    expect(error?.message).toContain("unprovable")
    expect(error?.innerStage).toBe("new-chat-settle")
    expect(error?.notDispatched).toBe(true)
  })
  test("positive control: zero user turns still proves fresh", async () => {
    const { page, state } = mockPage({ userTurns: 0 })
    await freshChat(page, site, SELECTORS, { settleTimeoutMs: 2000 })
    expect(state.newChatClicks).toBe(1)
    expect(state.navigations).toBe(0)
  })
  test("reviewed selectors.user is counted; turn-pair needs no scan", async () => {
    const page = { locator: () => ({ filter: () => ({
      count: async () => 2 }) }),
      evaluate: async () => { throw new Error("must not scan") } }
    expect(await countVisibleUserTurns(page,
      { ...SELECTORS, user: ".u" })).toBe(2)
    expect(await countVisibleUserTurns(page,
      { composer: "#c", send: "#s", newChat: "#n", busy: "#b",
        turnMode: "turn-pair", turn: ".t", turnAnswer: ".ta" })).toBe(0)
  })
  test("in-page scan: outermost visible non-empty user shapes only", async () => {
    const make = (text, { hidden = false, parent = null } = {}) => ({
      tagName: "DIV", innerText: text, parentElement: parent,
      getAttribute: (name) => name === "hidden" && hidden ? "" : null,
      getBoundingClientRect: () => ({ width: 100, height: 20 }),
      contains: () => false })
    const outer = make("my earlier prompt")
    const nested = make("my earlier prompt", { parent: outer })
    outer.contains = (other) => other === nested
    const hidden = make("parked", { hidden: true })
    const empty = make("   ")
    const nav = { tagName: "NAV", parentElement: null }
    const inNav = make("history title", { parent: nav })
    const previousDocument = globalThis.document
    const previousStyle = globalThis.getComputedStyle
    globalThis.document = { querySelectorAll: (selector) =>
      selector.includes("data-message-author-role")
        ? [outer, nested, hidden, empty, inNav] : [] }
    globalThis.getComputedStyle = () => ({ display: "block",
      visibility: "visible", opacity: "1" })
    try {
      const page = { evaluate: async (fn, arg) => fn(arg) }
      expect(await countVisibleUserTurns(page, SELECTORS)).toBe(1)
    } finally {
      globalThis.document = previousDocument
      if (previousStyle === undefined)
        delete globalThis.getComputedStyle
      else globalThis.getComputedStyle = previousStyle
    }
  })
})
