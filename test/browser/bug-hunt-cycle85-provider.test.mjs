// Cycle 85 fixer lane B regressions (H84-4, H84-11, H84-12).
// H84-4: structured next_step bypassed the resend filter and the
// filter missed synonyms (re-send, submit again, replay...).
// H84-11: guard sanitizer forwarded allow beside LOOP_DETECTED.
// H84-12: arena dispatchAllowed survived a section switch landing
// in a different section than the stamped target.
// Synthetic fixtures only; no website traffic.
import { describe, expect, test } from "bun:test"
import {
  defineBrowserProvider, sanitizedArenaRouting,
  sanitizedGuardState, siteGuidance
} from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

const stamped = (code, stamps = {}) =>
  Object.assign(new Error(`${code}: failed`), stamps)

describe("H84-4 resend synonyms filtered in guidance", () => {
  const synonyms = [
    "nothing was sent, re-send it", "submit the turn again",
    "post it once more", "replay the request",
    "re-submit the prompt", "dispatch it again",
    "send another message", "make another attempt",
    "nothing was submitted, try sending again",
    "the turn was not delivered, fire it again"
  ]
  for (const nextStep of synonyms) {
    test(`nextStep dropped: ${nextStep}`, () => {
      const guidance = siteGuidance("BROWSER_TURN_UNCERTAIN", "chatgpt",
        stamped("BROWSER_TURN_UNCERTAIN",
          { dispatchUncertain: true, innerStage: "send-click",
            nextStep }))
      expect(guidance).not.toContain(nextStep)
      expect(guidance).toMatch(/do not resend|will not be replayed/)
    })
  }
  test("safe negated synonyms kept", () => {
    const guidance = siteGuidance("BROWSER_TURN_UNCERTAIN", "chatgpt",
      stamped("BROWSER_TURN_UNCERTAIN",
        { dispatchUncertain: true, innerStage: "send-click",
          nextStep: "do not re-send; reconcile from tab evidence" }))
    expect(guidance).toContain("do not re-send")
  })
})

describe("H84-11 guard action/code coherence", () => {
  const wrap = (guardDecision) => sanitizedGuardState({ guardDecision })
  test("allow + loop-detected dropped", () => {
    expect(wrap({ action: "allow", kind: "tool-call", reason: null,
      code: "BROWSER_AGENT_LOOP_DETECTED" })).toBeNull()
  })
  test("accept + refusal code dropped; warn wrong code dropped", () => {
    expect(wrap({ action: "warn", kind: "tool-result", reason: null,
      code: "BROWSER_AGENT_LOOP_DETECTED" })).toBeNull()
    expect(wrap({ action: "allow", kind: "text", reason: null,
      code: null })).toBeNull()
  })
  test("coherent shapes kept", () => {
    expect(wrap({ action: "allow", kind: "tool-call", reason: null,
      code: null }).guardDecision.action).toBe("allow")
    expect(wrap({ action: "warn", kind: "tool-result",
      reason: "repeated-identical-result",
      code: "BROWSER_AGENT_LOOP_GUIDANCE" }).guardDecision.action)
      .toBe("warn")
    expect(wrap({ action: "stop", kind: "tool-call",
      reason: "loop-after-guidance",
      code: "BROWSER_AGENT_LOOP_DETECTED" }).guardDecision.action)
      .toBe("stop")
  })
})

describe("H84-12 arena wrong-section dispatch", () => {
  const announcement =
    "Arena section switch: text -> code between turns (coding hint)."
  const base = { action: "switch", code: null, targetSection: "code",
    dispatchAllowed: true, substitution: "none", announcement }
  const wrap = (arenaRouting) =>
    sanitizedArenaRouting({ arenaRouting }).arenaRouting
  test("switch landing in wrong section forces dispatch false", () => {
    const out = wrap({ ...base, sectionSwitch: { state: "switched",
      from: "text", to: "search", announced: true, fixture: false } })
    expect(out.dispatchAllowed).toBe(false)
    expect(out.targetSection).toBe("code")
  })
  test("stay beside switched, switch beside not-required refused", () => {
    const staySwitched = sanitizedArenaRouting({ arenaRouting:
      { action: "stay", code: null, targetSection: "code",
        dispatchAllowed: true, substitution: "none",
        announcement: "Arena section switch: text -> code between turns (coding hint).",
        sectionSwitch: { state: "switched", from: "text", to: "code",
          announced: true, fixture: false } } })
    expect(staySwitched?.arenaRouting.dispatchAllowed ?? false)
      .toBe(false)
    expect(wrap({ ...base, sectionSwitch: { state: "not-required",
      from: "code", to: "code", announced: false, fixture: false } })
      .dispatchAllowed).toBe(false)
  })
  test("coherent landed switch keeps dispatch", () => {
    expect(wrap({ ...base, sectionSwitch: { state: "switched",
      from: "text", to: "code", announced: true, fixture: false } })
      .dispatchAllowed).toBe(true)
    expect(wrap({ action: "stay", code: null, targetSection: "text",
      dispatchAllowed: true, substitution: "none", announcement: null,
      sectionSwitch: { state: "not-required", from: "text",
        to: "text", announced: false, fixture: false } })
      .dispatchAllowed).toBe(true)
  })
})

describe("H84-4 structured next_step filtered", () => {
  test("provider response replaces resend-inviting next_step", async () => {
    const original = BrowserRuntime.prototype.chatTurn
    BrowserRuntime.prototype.chatTurn = async () => {
      throw stamped("BROWSER_CHECKPOINT_CONFLICT", {
        dispatchState: "uncertain", dispatched: null,
        innerStage: "checkpoint-cas",
        nextStep: "nothing was sent, re-submit the turn again" })
    }
    const hooks = await defineBrowserProvider("duckai")(
      {}, { existingBrowser: false })
    try {
      const loader = await hooks.auth.loader(async () => (
        { type: "oauth", access: newProfileId(),
          refresh: "browser:duckai" }))
      const response = await loader.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: JSON.stringify({ model: "current",
          messages: [{ role: "user", content: "hi" }] }) })
      const payload = await response.json()
      expect(payload.error.next_step).toContain("do not resend")
      expect(payload.error.next_step).not.toContain("re-submit")
      expect(payload.error.message).not.toContain("re-submit")
    } finally {
      BrowserRuntime.prototype.chatTurn = original
      await hooks.dispose()
    }
  })
})
