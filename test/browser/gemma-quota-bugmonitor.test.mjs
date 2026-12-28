import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sendChat, hasGemmaGuestQuotaGate, hasGemmaQuotaGate, guestQuotaGateError, inspectTurnState } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { appendDiagnosticsLog } from "../../src/browser/diagnostics.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"

// Live shape 2026-12-20 (gemma-agent.png + agent-loop log): read_file and
// write_file really ran (answers 1-2), the tool-result turn's answer
// (answer 3) triggered a guard-repair internal turn, and that repair
// met the pink "Guest quota exceeded. Please sign in to continue."
// banner with a Continue with Google button. No new answer ever
// landed (ans=3 busy=0), yet completion waited the full 120 s bound
// (2m4.141s host call) and surfaced BROWSER_TURN_UNCERTAIN. The quota
// gate must instead fail precisely and fast, never resend, and the
// bug monitor must record the final-confirmation stage exactly.
const SELECTORS = { composer: "#c", send: "#s", newChat: "#n", assistant: ".a", busy: "#busy" }
const site = siteById("gemma")

function mockPage({ quotaAtStart = false, quotaAfterSend = false, priorAnswers = [] } = {}) {
  const state = { composerValue: "", answers: [...priorAnswers], sent: 0, submitted: 0, quota: quotaAtStart }
  // One persistent composer element (7117517f H61-6): the identity
  // stamp fails closed when it cannot be read back, and a fresh
  // object per evaluate (ignoring the stamp argument) models an
  // unprovable composer, not a stable tab.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator,
      first: () => locator,
      count: async () => 1,
      isEditable: async () => true,
      isEnabled: async () => true,
      click: async () => {},
      focus: async () => {},
      getAttribute: async () => null,
      innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn) => fn([]),
      ...extra
    }
    return locator
  }
  const answersLocator = () => {
    const locator = {
      filter: () => locator,
      count: async () => state.answers.length,
      nth: (index) => control({ innerText: async () => state.answers[index] }),
      evaluateAll: async (fn) => fn(state.answers.map((text) => ({ innerText: text })))
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) => {
      if (arg && typeof arg === "object" && arg.gemmaGuestQuotaGate === true) return state.quota
      if (typeof arg === "string" && arg.includes("recaptcha")) return false
      if (arg && typeof arg === "object" && arg.token)
        return [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      return { width: 1280, height: 800 }
    },
    locator: (selector) => {
      if (selector === SELECTORS.assistant) return answersLocator()
      if (selector === SELECTORS.busy) return control({ evaluateAll: async (fn) => fn([]) })
      if (selector === SELECTORS.composer)
        return control({ fill: async (text) => { state.composerValue = text } })
      if (selector === SELECTORS.send || selector.startsWith("[data-maxrouter-send="))
        return control({
          click: async (options) => {
            if (options?.trial) return
            state.sent++
            state.composerValue = ""
            if (quotaAfterSend) state.quota = true
          }
        })
      return control()
    }
  }
  return { page, state }
}

test("gemma quota gate visible before a repair dispatch: login-required, not dispatched, fast", async () => {
  const { page, state } = mockPage({
    quotaAtStart: true,
    priorAnswers: ["read call", "write call", "done claim"]
  })
  const started = Date.now()
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "guard repair", expectedAnswers: 3, timeoutMs: 30_000,
    onSubmit: () => { state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_LOGIN_REQUIRED")
  expect(error?.message).toContain("guest quota")
  expect(error?.notDispatched).toBe(true)
  expect(error?.guestQuotaGate).toBe(true)
  expect(error?.innerStage).toBe("guest-quota-gate")
  expect(state.submitted).toBe(0)
  expect(state.sent).toBe(0)
  expect(Date.now() - started).toBeLessThan(5_000)
})

test("gemma quota gate after dispatch with no new answer: site-refused fast, exactly one send", async () => {
  const { page, state } = mockPage({
    quotaAfterSend: true,
    priorAnswers: ["read call", "write call", "done claim"]
  })
  const started = Date.now()
  const error = await sendChat(page, site, SELECTORS, {
    prompt: "guard repair", expectedAnswers: 3, timeoutMs: 30_000,
    onSubmit: () => { state.submitted++ }
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_SITE_ERROR")
  expect(error?.message).toContain("guest quota")
  expect(error?.message).not.toContain("BROWSER_TURN_UNCERTAIN")
  expect(error?.guestQuotaGate).toBe(true)
  expect(error?.notDispatched).toBeUndefined()
  expect(state.submitted).toBe(1)
  expect(state.sent).toBe(1)
  expect(Date.now() - started).toBeLessThan(10_000)
  // Reconciliation evidence: quota gate counts as a site error beside
  // the unchanged answer count, so stall reconciliation can prove
  // site-refused instead of leaving the turn uncertain.
  const turn = await inspectTurnState(page, SELECTORS, site)
  expect(turn.answers).toBe(3)
  expect(turn.busy).toBe(false)
  expect(turn.errors).toBeGreaterThan(0)
  expect(turn.guestQuotaGate).toBe(true)
})

test("quota detector is gemma-only and fail-soft on unreadable pages", async () => {
  const { page } = mockPage({ quotaAtStart: true })
  expect(await hasGemmaGuestQuotaGate(page, site, SELECTORS)).toBe(true)
  expect(await hasGemmaGuestQuotaGate(page, siteById("duckai"), SELECTORS)).toBe(false)
  const broken = { evaluate: async () => { throw new Error("detached") } }
  expect(await hasGemmaGuestQuotaGate(broken, site, SELECTORS)).toBe(false)
  // Unknown is not clear: unreadable detector reports unknown, and
  // the pre-submit error is precise + notDispatched, never a guess.
  expect(await hasGemmaQuotaGate(broken, site, SELECTORS))
    .toEqual({ kind: "unknown" })
  const unknown = guestQuotaGateError("pre-submit", { kind: "unknown" })
  expect(unknown.notDispatched).toBe(true)
  expect(unknown.quotaGateUnknown).toBe(true)
  expect(unknown.guestQuotaGate).toBe(false)
  expect(unknown.message).toContain("could not verify")
})

test("bug monitor record: final-confirmation uncertain is structured and secret-free", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-gemma-bug-"))
  try {
    const path = await appendDiagnosticsLog("gemma", {
      stage: "send-and-wait", code: "BROWSER_TURN_UNCERTAIN",
      fingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      counts: { assistant: 3, busy: 0 },
      prompt: "SECRET-PROMPT", cookie: "SECRET-COOKIE", profile: "SECRET-PROFILE",
      bug: {
        schema: "maxrouter-bug-v1", site: "gemma", step: "send-and-wait",
        model: "Gemma 4 26B", modelId: "gemma/ui2-1a5f687efad7a1c6d7b8493d33e80f40",
        timing: { elapsedMs: 124_141, timeoutMs: 120_000, secret: "SECRET-TIMING" },
        errorClass: "turn-uncertain",
        fingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        toolLoop: {
          stage: "final-confirmation", outcome: "uncertain",
          sends: 2, guardRepairs: 1, markerRepairs: 0, ackRepairs: 0,
          answersBefore: 2, answersObserved: 3, expectedAnswers: 3, busy: false,
          prompt: "SECRET-TOOL-PROMPT"
        },
        personal: "SECRET-PERSONAL"
      }
    }, { root })
    const text = await readFile(path, "utf8")
    const entry = JSON.parse(text.trim())
    expect(entry.bug).toEqual({
      schema: "maxrouter-bug-v1", site: "gemma", step: "send-and-wait",
      model: "Gemma 4 26B", modelId: "gemma/ui2-1a5f687efad7a1c6d7b8493d33e80f40",
      timing: { elapsedMs: 124_141, timeoutMs: 120_000 },
      errorClass: "turn-uncertain",
      fingerprint: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      toolLoop: {
        stage: "final-confirmation", outcome: "uncertain",
        sends: 2, guardRepairs: 1, markerRepairs: 0, ackRepairs: 0,
        answersBefore: 2, answersObserved: 3, expectedAnswers: 3, busy: false
      }
    })
    expect(text).not.toContain("SECRET")
    // A planted line with extra bug fields is not retained verbatim.
    const path2 = await appendDiagnosticsLog("gemma", {
      stage: "send-and-wait", code: "BROWSER_LOGIN_REQUIRED",
      bug: { schema: "maxrouter-bug-v1", site: "gemma", step: "guest-quota-gate",
        model: "x".repeat(500), errorClass: "not-a-class",
        toolLoop: { stage: "guard-repair", outcome: "login-required" } }
    }, { root })
    const lines = (await readFile(path2, "utf8")).trim().split("\n")
    expect(lines.length).toBe(2)
    const second = JSON.parse(lines[1])
    expect(second.bug.model).toBeNull()
    expect(second.bug.errorClass).toBe("other")
    expect(second.bug.toolLoop.stage).toBe("guard-repair")
    expect(second.bug.toolLoop.outcome).toBe("login-required")
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("runtime bug monitor emits the final-confirmation uncertain record to disk", async () => {
  const root = await mkdtemp(join(tmpdir(), "oma-gemma-runtime-bug-"))
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 120_000 })
  try {
    const error = new Error("BROWSER_TURN_UNCERTAIN")
    Object.defineProperties(error, {
      snifferSnapshot: {
        value: {
          stage: "send-and-wait", code: "BROWSER_TURN_UNCERTAIN",
          counts: { assistant: 3, busy: 0 },
          fingerprint: "abcdef0123456789".repeat(4),
          buttons: [{ role: "button", label: "Send message", type: "button",
            testid: null, disabled: false, w: 36, h: 36, pos: "right" }]
        }, configurable: true
      }
    })
    runtime.attachBugContext(error, {
      entry: {
        answers: 3, answersAtDispatch: 3, dispatches: 2,
        awaitingToolCallName: "write_file",
        toolTurnState: {
          sends: 2, guardRepairs: 1, markerRepairs: 0, ackRepairs: 0,
          pending: { kind: "guard-repair" }
        }
      },
      identity: { model: "gemma/ui2-1a5f687efad7a1c6d7b8493d33e80f40" },
      stage: "send-and-wait", startedAt: Date.now() - 124_141,
      answersBefore: 2, toolResultTurn: true, profile: "fixture-profile"
    })
    await runtime.recordDiagnostics(error, null)
    const text = await readFile(join(root, "diagnostics", "gemma.jsonl"), "utf8")
    const entry = JSON.parse(text.trim())
    expect(entry.site).toBe("gemma")
    expect(entry.code).toBe("BROWSER_TURN_UNCERTAIN")
    expect(entry.bug.schema).toBe("maxrouter-bug-v1")
    expect(entry.bug.step).toBe("send-and-wait")
    expect(entry.bug.modelId).toBe("gemma/ui2-1a5f687efad7a1c6d7b8493d33e80f40")
    expect(entry.bug.timing.timeoutMs).toBe(120_000)
    expect(entry.bug.timing.elapsedMs).toBeGreaterThanOrEqual(124_141)
    expect(entry.bug.errorClass).toBe("turn-uncertain")
    expect(entry.bug.fingerprint).toBe("abcdef0123456789".repeat(4))
    expect(entry.bug.toolLoop).toEqual({
      stage: "guard-repair", outcome: "uncertain", sends: 2,
      guardRepairs: 1, markerRepairs: 0, ackRepairs: 0,
      answersBefore: 2, answersObserved: 3, expectedAnswers: 3, busy: false
    })
    expect(text).not.toContain("write_file")
    expect(text).not.toContain("fixture-profile")
  } finally {
    await runtime.dispose().catch(() => {})
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})
