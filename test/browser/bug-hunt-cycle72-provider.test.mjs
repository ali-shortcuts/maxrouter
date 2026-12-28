// Cycle 72 lane B regressions (H71-2, H71-5).
//
// H71-2: the provider read only notDispatched/dispatchAttempted
// booleans, so explicit uncertain truth from the lower layers
// (dispatchState "uncertain"/"unknown", dispatched:null,
// dispatchUncertain, reconcile-uncertain queue timeout, host-turn
// timeout with unrecorded dispatch) forwarded no structured
// dispatch_attempted/automatic_retry at all, and a dispatched
// stamp beside dispatchAttempted:false forwarded false. A host
// reading either as "never sent" could resend a landed turn.
// Explicit unknown is now dispatch_attempted:null +
// dispatch_state:"uncertain" + automatic_retry:false with exact
// inner_stage/next_step and do-not-resend guidance; proven
// dispatch is true; proven not-dispatched stays false; no stamp
// stays absent.
//
// H71-5: tool opt-ins were captured once at plugin construction,
// so the documented revoke-by-deleting-the-entry plus
// refresh-models kept advertising/gating tools on the stale
// snapshot until a host restart. Opt-ins are re-read fresh at
// each enumeration/tool turn.
// Synthetic fixtures only; no website traffic.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  defineBrowserProvider, sanitizedDispatchState,
  sanitizedRefusalState, siteGuidance
} from "../../src/browser/provider.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  createHostTurnDeadline, queueTimeoutError
} from "../../src/browser/turn-deadline.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { TOOL_OPT_IN_ACK } from "../../src/browser/model-tests.mjs"

const stamped = (code, stamps = {}) =>
  Object.assign(new Error(`${code}: failed`), stamps)

describe("H71-2 explicit uncertain truth propagates structured", () => {
  test("every uncertain spelling is null + automaticRetry false", () => {
    const shapes = [
      queueTimeoutError("reconcile-uncertain", 1000),
      stamped("BROWSER_CHECKPOINT_CONFLICT",
        { dispatchState: "uncertain", dispatched: null,
          resumable: true }),
      stamped("BROWSER_ARENA_SWITCH_UNCERTAIN_TURN",
        { dispatched: null, innerStage: "arena-uncertain-turn" }),
      stamped("BROWSER_TURN_UNCERTAIN", { dispatchUncertain: true }),
      stamped("BROWSER_CHECKPOINT_EXPIRED",
        { dispatchState: "unknown" }),
      // Uncertain beside a contradictory not-dispatched claim:
      // unknown wins, never false.
      stamped("BROWSER_CHECKPOINT_CONFLICT",
        { dispatchState: "uncertain", notDispatched: true,
          dispatchAttempted: false }),
      createHostTurnDeadline({ timeoutMs: 1 })
        .timeoutError("host-turn")
    ]
    for (const error of shapes)
      expect(sanitizedDispatchState(error), error.message)
        .toEqual({ dispatchAttempted: null, automaticRetry: false })
  })

  test("proven dispatch beats a contradictory false stamp", () => {
    for (const stamps of [
      { dispatched: true, notDispatched: false,
        dispatchAttempted: false },
      { dispatchState: "dispatched", dispatchAttempted: false },
      { notDispatched: false },
      { dispatched: null, notDispatched: false,
        automaticRetry: false }
    ])
      expect(sanitizedDispatchState(
        stamped("BROWSER_CAPTCHA_REQUIRED", stamps)))
        .toEqual({ dispatchAttempted: true, automaticRetry: false })
  })

  test("proven not-dispatched and unstamped stay exact", () => {
    expect(sanitizedDispatchState(stamped("BROWSER_LOGIN_REQUIRED",
      { notDispatched: true })))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
    expect(sanitizedDispatchState(stamped("BROWSER_UI_TIMEOUT")))
      .toBeNull()
    // A proven not-dispatched stamp wins over an uncertain code.
    expect(sanitizedDispatchState(stamped("BROWSER_TURN_UNCERTAIN",
      { notDispatched: true })))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
  })

  test("uncertain site refusal keeps metadata with attempted null", () => {
    const refusal = stamped("BROWSER_SITE_ERROR",
      { httpStatus: 403, diagnosis: "site-http-refusal",
        dispatchState: "uncertain", notDispatched: true })
    expect(sanitizedRefusalState(refusal)).toEqual({
      httpStatus: 403, diagnosis: "site-http-refusal",
      dispatchAttempted: null, automaticRetry: false })
    const dispatched = stamped("BROWSER_SITE_ERROR",
      { httpStatus: 403, diagnosis: "site-http-refusal",
        dispatched: true, dispatchAttempted: false })
    expect(sanitizedRefusalState(dispatched).dispatchAttempted)
      .toBe(true)
  })

  test("guidance never invites resend beside uncertain/dispatched", () => {
    const checkpoint = stamped("BROWSER_CHECKPOINT_CONFLICT", {
      dispatchState: "uncertain", dispatched: null,
      innerStage: "checkpoint-cas",
      nextStep: "do-not-resend: reconcile from tab evidence" })
    const text = siteGuidance(
      "BROWSER_CHECKPOINT_CONFLICT", "duckai", checkpoint)
    expect(text).toContain("dispatch state of this turn is unknown")
    expect(text).toContain("inner stage checkpoint-cas")
    expect(text).toContain("do not resend")
    expect(text).toContain("reconcile from tab evidence")
    expect(text).not.toContain("nothing was dispatched")

    const captcha = stamped("BROWSER_CAPTCHA_REQUIRED",
      { dispatched: true, dispatchAttempted: false,
        innerStage: "challenge-wait" })
    const captchaText = siteGuidance(
      "BROWSER_CAPTCHA_REQUIRED", "duckai", captcha)
    expect(captchaText).toContain("already dispatched")
    expect(captchaText).toContain("do not resend")
    expect(captchaText).not.toContain("then send again")

    // Proven not-dispatched guidance is unchanged.
    expect(siteGuidance("BROWSER_QUEUE_TIMEOUT", "duckai",
      stamped("BROWSER_QUEUE_TIMEOUT", { notDispatched: true })))
      .toContain("nothing was dispatched")
  })

  test("provider response carries null, stage, next step, guidance",
    async () => {
      const original = BrowserRuntime.prototype.chatTurn
      BrowserRuntime.prototype.chatTurn = async () => {
        throw stamped("BROWSER_CHECKPOINT_CONFLICT", {
          dispatchState: "uncertain", dispatched: null,
          resumable: true, innerStage: "checkpoint-cas",
          nextStep: "do-not-resend: check the site tab and "
            + "reconcile from tab evidence" })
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
        expect(payload.error.code).toBe("BROWSER_CHECKPOINT_CONFLICT")
        expect(payload.error.dispatch_attempted).toBeNull()
        expect(payload.error.dispatch_state).toBe("uncertain")
        expect(payload.error.automatic_retry).toBe(false)
        expect(payload.error.inner_stage).toBe("checkpoint-cas")
        expect(payload.error.next_step)
          .toContain("reconcile from tab evidence")
        expect(payload.error.message).toContain("do not resend")
        expect(payload.error.message)
          .not.toContain("nothing was dispatched")
      } finally {
        BrowserRuntime.prototype.chatTurn = original
        await hooks.dispose()
      }
    })
})

describe("H71-5 tool opt-in revoke/refresh is honored live", () => {
  test("grant after construction applies, revoke drops it", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-cycle72-"))
    const previous = process.env.MAXROUTER_CONFIG_DIR
    process.env.MAXROUTER_CONFIG_DIR = root
    const identity = createModelIdentity(
      { site: "duckai", value: "model-a", name: "Model A" })
    const row = { id: identity.id, name: "Model A", value: "model-a",
      identity: { site: "duckai", mode: null, modality: null,
        provider: null, value: "model-a" } }
    const now = Date.now()
    const entry = { modelId: identity.id,
      acknowledged: TOOL_OPT_IN_ACK,
      issuedAt: now - 1000, expiresAt: now + 86_400_000 }
    const writeConfig = (toolOptIns) => writeFile(
      join(root, "browser.json"), JSON.stringify({ sites: {
        duckai: { existingBrowser: false, toolOptIns } } }))
    const originalModels = BrowserRuntime.prototype.models
    const originalChat = BrowserRuntime.prototype.chatTurn
    let chatCalls = 0
    BrowserRuntime.prototype.models =
      async () => new Map([[identity.id, row]])
    BrowserRuntime.prototype.chatTurn = async () => {
      chatCalls++
      return { text: "ok", conversationId: null }
    }
    await writeConfig([])
    const hooks = await defineBrowserProvider("duckai")({}, {})
    try {
      const auth = { type: "oauth", access: newProfileId(),
        refresh: "browser:duckai" }
      const listed = () => hooks.provider.models(null, { auth })
      const loader = await hooks.auth.loader(async () => auth)
      const toolTurn = () => loader.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: JSON.stringify({
          model: identity.id,
          messages: [{ role: "user", content: "read a.txt" }],
          tools: [{ type: "function", function: { name: "read",
            description: "Read a file",
            parameters: { type: "object",
              properties: { path: { type: "string" } },
              required: ["path"] } } }],
          tool_choice: "auto" }) })

      // No opt-in at construction: tools off, gate refuses.
      expect((await listed())[identity.id].tool_call).toBe(false)
      expect((await (await toolTurn()).json()).error.code)
        .toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
      expect(chatCalls).toBe(0)

      // Owner adds the entry and refreshes: no restart needed.
      await writeConfig([entry])
      expect((await listed())[identity.id].tool_call).toBe(true)
      expect((await toolTurn()).status).toBe(200)
      expect(chatCalls).toBe(1)

      // Owner revokes by deleting the entry and refreshes: the
      // stale snapshot must not keep tools advertised or gated in.
      await writeConfig([])
      expect((await listed())[identity.id].tool_call).toBe(false)
      expect((await (await toolTurn()).json()).error.code)
        .toBe("BROWSER_TOOL_OPT_IN_REQUIRED")
      expect(chatCalls).toBe(1)
    } finally {
      BrowserRuntime.prototype.models = originalModels
      BrowserRuntime.prototype.chatTurn = originalChat
      await hooks.dispose()
      if (previous === undefined)
        delete process.env.MAXROUTER_CONFIG_DIR
      else process.env.MAXROUTER_CONFIG_DIR = previous
      await rm(root, { recursive: true, force: true })
    }
  })
})
