// Bug hunt cycle 71 regression (monitor, H70-5): a codeless chat
// failure/cancel (no error, no detail code) filed retry.safety
// "manual" with dispatched:null -- manual-resend guidance over a
// turn that may already be in the conversation, a duplicate-send
// invitation. Unknown dispatch on a dispatch-relevant codeless
// failure/cancel now files safety "unknown" (an explicit "unsafe"
// claim is preserved) with do-not-resend-check-site-tab guidance
// and the exact cause/innerStage recorded beside it. Proven
// not-dispatched, non-chat operations and explicit human-gate
// (challenge/Terms) stops keep their exact guidance.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const codeless = (extra = {}) => sanitizeBugEvent({ site: "duckai",
  operation: "chat", stage: "chat-turn", outcome: "failed", ...extra })

describe("H70-5 codeless chat failure/cancel, unknown dispatch", () => {
  test("codeless chat failure is do-not-resend, never manual/safe", () => {
    const event = codeless({ detail: { innerStage: "send-click" } })
    expect(event.error).toBeNull()
    expect(event.outcome).toBe("failed")
    expect(event.retry.dispatched).toBeNull()
    expect(event.retry.safety).toBe("unknown")
    expect(event.retry.automaticRetry).toBe(false)
    expect(event.detail.dispatchedState).toBe("unknown")
    expect(event.detail.cause).toBe("uncertain-dispatch")
    expect(event.detail.rootCause).toBe("uncertain-dispatch")
    expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
    // Exact where: the inner stage rides beside the guidance.
    expect(event.detail.innerStage).toBe("send-click")
    expect(event.detail.causeChain.innerStage).toBe("send-click")
    expect(event.detail.causeChain.dispatchedState).toBe("unknown")
    expect(event.detail.evidence.missing).toContain("dispatched-state")
    expect(event.detail.evidence.missing).toContain("error-code")
  })

  test("codeless chat cancel keeps cancelled cause, drops manual", () => {
    const event = codeless({ outcome: "cancelled",
      detail: { innerStage: "turn-deadline" } })
    expect(event.outcome).toBe("cancelled")
    expect(event.retry.dispatched).toBeNull()
    expect(event.retry.safety).toBe("unknown")
    expect(event.detail.cause).toBe("cancelled")
    expect(event.detail.nextAction).toBe("do-not-resend-check-site-tab")
    expect(event.detail.innerStage).toBe("turn-deadline")
  })

  test("tool-loop and chat-turn stage shapes are dispatch-relevant", () => {
    for (const shape of [
      { operation: "tool-loop", stage: "tool-loop" },
      { operation: "runtime", stage: "chat-turn" },
      { operation: "chat", stage: "bridge-chat-turn" }
    ]) {
      const event = codeless(shape)
      expect(event.retry.safety, JSON.stringify(shape)).toBe("unknown")
      expect(event.detail.nextAction, JSON.stringify(shape))
        .toBe("do-not-resend-check-site-tab")
    }
    const cancel = codeless({ operation: "tool-loop",
      outcome: "cancelled" })
    expect(cancel.retry.safety).toBe("unknown")
    expect(cancel.detail.nextAction).toBe("do-not-resend-check-site-tab")
  })

  test("caller safe/manual claims cannot earn resend guidance", () => {
    for (const safety of ["safe", "manual", "not-applicable"]) {
      const event = codeless({ retry: { safety } })
      expect(event.retry.safety, safety).toBe("unknown")
      expect(event.detail.nextAction, safety)
        .toBe("do-not-resend-check-site-tab")
    }
    // An explicit unsafe claim is preserved, never downgraded.
    expect(codeless({ retry: { safety: "unsafe" } }).retry.safety)
      .toBe("unsafe")
    expect(codeless({ outcome: "cancelled",
      retry: { safety: "manual" } }).retry.safety).toBe("unknown")
  })

  test("read-back re-sanitize keeps do-not-resend guidance", () => {
    const stored = JSON.parse(JSON.stringify(
      codeless({ detail: { innerStage: "send-click" } })))
    const reread = sanitizeBugEvent(stored)
    expect(reread.retry.dispatched).toBeNull()
    expect(reread.retry.safety).toBe("unknown")
    expect(reread.detail.cause).toBe("uncertain-dispatch")
    expect(reread.detail.nextAction).toBe("do-not-resend-check-site-tab")
    expect(reread.detail.innerStage).toBe("send-click")
  })

  test("proven not-dispatched guidance is preserved", () => {
    const failed = codeless({ retry: { dispatched: false } })
    expect(failed.retry.dispatched).toBe(false)
    expect(failed.retry.safety).toBe("manual")
    expect(failed.detail.dispatchedState).toBe("not-dispatched")
    expect(failed.detail.nextAction).toBe("send-bug-monitor-file")
    const cancelled = codeless({ outcome: "cancelled",
      detail: { notDispatched: true } })
    expect(cancelled.retry.dispatched).toBe(false)
    expect(cancelled.retry.safety).toBe("manual")
    expect(cancelled.detail.nextAction).toBe("none")
  })

  test("non-chat codeless failure guidance is preserved", () => {
    for (const operation of ["connect", "discovery", "doctor"]) {
      const event = sanitizeBugEvent({ site: "duckai", operation,
        outcome: "failed" })
      expect(event.retry.safety, operation).toBe("manual")
      expect(event.detail.cause, operation).toBe("unknown")
      expect(event.detail.nextAction, operation)
        .toBe("send-bug-monitor-file")
    }
  })

  test("explicit human-gate stops keep their manual gate step", () => {
    const terms = codeless({ stage: "terms-seen" })
    expect(terms.retry.safety).toBe("manual")
    expect(terms.detail.cause).toBe("terms-required")
    expect(terms.detail.nextAction).toBe("accept-terms-manually-or-stop")
    const challenge = codeless({ detail: { gate: "duck-challenge" } })
    expect(challenge.retry.safety).toBe("manual")
    expect(challenge.detail.cause).toBe("human-verification")
    expect(challenge.detail.nextAction)
      .toBe("solve-verification-in-site-tab")
    const blocked = codeless({ outcome: "blocked", stage: "terms-seen" })
    expect(blocked.retry.safety).toBe("manual")
    expect(blocked.detail.nextAction).toBe("accept-terms-manually-or-stop")
  })

  test("succeeded/started codeless chat events are untouched", () => {
    for (const outcome of ["succeeded", "started"]) {
      const event = codeless({ outcome })
      expect(event.retry.safety, outcome).toBe("not-applicable")
      expect(event.detail.cause, outcome).toBe("none")
      expect(event.detail.nextAction, outcome).toBe("none")
    }
  })
})
