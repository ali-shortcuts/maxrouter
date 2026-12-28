// Bug-hunt cycle 29 regressions (K28-1, K28-2, K28-3, K28-9).
//
// K28-1: a repair-boundary checkpoint write failure dropped the
// queued repair item (boundary first, queue.unshift after), so a
// resume dispatched the next queued item (chunk part 2 with part 1
// never acked) or terminally failed. The item is now retained as
// the pending item before the boundary write and resumes first.
// K28-2: the dispatch-truth guard used dispatchCount > 1, so
// exactly one proven prior send plus a notDispatched stamp was
// forwarded as "never sent" (duplicate-resend risk). One proven
// send already contradicts not-dispatched everywhere.
// K28-3: explicit init.body:null was ignored and the original
// Request body dispatched; null headers/signal resurrected the
// cleared Request values. Explicit null clears; only an absent
// key inherits.
// K28-9: precise codes (model identity drift, composer not empty,
// Arena terms gate / snapshot invalid / section unknown) were
// missing from the provider CODES allowlist and collapsed to
// BROWSER_OPERATION_FAILED with no guidance. They now surface
// exactly at every layer with innerStage + next step.
// Synthetic fixtures only; no website traffic.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  defineBrowserProvider, isAllowlistedFailureCode, safeFailure,
  sanitizedDispatchState, sanitizedRefusalState, siteGuidance
} from "../../src/browser/provider.mjs"
import { readBridgeBody } from "../../src/browser/request-body.mjs"
import { nextStepForCode } from "../../src/browser/cli-errors.mjs"
import { sanitizeBugEvent, BUG_INNER_STAGES }
  from "../../src/browser/bug-monitor.mjs"
import { arenaSection, ArenaSectionSwitcher }
  from "../../src/browser/arena-switcher.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { CheckpointStore } from "../../src/browser/checkpoint.mjs"
import { digest } from "../../src/browser/conversations.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

const stamp = (fields) => Object.assign(new Error("X"), fields)

describe("K28-2 exactly one prior send contradicts not-dispatched", () => {
  test("sanitizedDispatchState resolves count 1 to dispatched", () => {
    expect(sanitizedDispatchState(stamp(
      { notDispatched: true, dispatchCount: 1 })))
      .toEqual({ dispatchAttempted: true, automaticRetry: false })
    expect(sanitizedDispatchState(stamp(
      { dispatchAttempted: false, dispatchCount: 1 })))
      .toEqual({ dispatchAttempted: true, automaticRetry: false })
    // Proven never-sent stays false: count 0 or absent.
    expect(sanitizedDispatchState(stamp(
      { notDispatched: true, dispatchCount: 0 })))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
    expect(sanitizedDispatchState(stamp({ notDispatched: true })))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
    expect(sanitizedDispatchState(stamp(
      { dispatchAttempted: false, dispatchCount: 0 })))
      .toEqual({ dispatchAttempted: false, automaticRetry: false })
  })

  test("sanitizedRefusalState keeps the refusal at count 1", () => {
    const refusal = (fields) => Object.assign(
      new Error("BROWSER_SITE_ERROR: refused"),
      { httpStatus: 403, diagnosis: "site-http-refusal", ...fields })
    expect(sanitizedRefusalState(refusal(
      { notDispatched: true, dispatchAttempted: false,
        dispatchCount: 1 })))
      .toEqual({ httpStatus: 403, diagnosis: "site-http-refusal",
        dispatchAttempted: true, automaticRetry: false })
    // Truly pre-submit refusal still returns null.
    expect(sanitizedRefusalState(refusal(
      { notDispatched: true, dispatchCount: 0 }))).toBeNull()
  })

  test("message-too-large guidance never claims pre-dispatch at count 1", () => {
    const code = "EXISTING_BROWSER_MESSAGE_TOO_LARGE"
    const contradicted = siteGuidance(code, "duckai", stamp(
      { notDispatched: true, dispatchCount: 1 }))
    expect(contradicted).not.toContain("before dispatch")
    expect(contradicted).toContain("do not resend")
    const contradictedFalse = siteGuidance(code, "duckai", stamp(
      { dispatchAttempted: false, dispatchCount: 1 }))
    expect(contradictedFalse).not.toContain("before dispatch")
    const proven = siteGuidance(code, "duckai", stamp(
      { notDispatched: true, dispatchCount: 0 }))
    expect(proven).toContain("before dispatch")
  })
})

describe("K28-3 explicit null clears body/headers/signal", () => {
  const url = "https://multiverse-browser.invalid/v1/chat/completions"
  const body = JSON.stringify({ model: "current",
    messages: [{ role: "user", content: "hi" }] })

  test("readBridgeBody: null clears, undefined inherits", async () => {
    const cleared = new Request(url, { method: "POST", body })
    expect(await readBridgeBody(cleared, null)).toBe("")
    expect(cleared.body.locked).toBe(false)
    const inherited = new Request(url, { method: "POST", body })
    expect(await readBridgeBody(inherited, undefined)).toBe(body)
  })

  test("provider fetch: null body refuses, null headers/signal clear", async () => {
    const original = BrowserRuntime.prototype.chatTurn
    const seen = []
    BrowserRuntime.prototype.chatTurn =
      async (_profile, _body, signal, scope) => {
        seen.push({ signal, scope })
        return { text: "ok", conversationId: null }
      }
    const hooks = await defineBrowserProvider("duckai")(
      {}, { existingBrowser: false })
    try {
      const loader = await hooks.auth.loader(async () => (
        { type: "oauth", access: newProfileId(),
          refresh: "browser:duckai" }))
      // Explicit null body: the original Request body must not
      // dispatch; empty body refuses INVALID_MESSAGES.
      const nullBody = await loader.fetch(
        new Request(url, { method: "POST", body }),
        { method: "POST", body: null })
      expect(nullBody.status).toBe(400)
      expect((await nullBody.json()).error.code)
        .toBe("INVALID_MESSAGES")
      expect(seen).toHaveLength(0)
      // Explicit null headers/signal: the Request's conversation
      // scope and aborted signal must not resurrect.
      const abort = new AbortController()
      abort.abort()
      const request = new Request(url, { method: "POST", body,
        headers: { "x-maxrouter-conversation-id": "conv-1" },
        signal: abort.signal })
      const cleared = await loader.fetch(request,
        { method: "POST", body, headers: null, signal: null })
      expect(cleared.status).toBe(200)
      expect(seen).toHaveLength(1)
      expect(seen[0].scope.key).toBeNull()
      expect(seen[0].signal).toBeUndefined()
      // Absent keys still inherit the Request scope.
      const inherited = await loader.fetch(
        new Request(url, { method: "POST", body,
          headers: { "x-maxrouter-conversation-id": "conv-1" } }),
        { method: "POST", body })
      expect(inherited.status).toBe(200)
      expect(seen[1].scope.key).toBe("conv-1")
    } finally {
      BrowserRuntime.prototype.chatTurn = original
      await hooks.dispose()
    }
  })
})

describe("K28-9 precise codes surface at every layer", () => {
  const cases = [
    ["BROWSER_MODEL_IDENTITY_DRIFT", "deepseek-verify-selection",
      "identity-drift"],
    ["BROWSER_COMPOSER_NOT_EMPTY", "composer-draft",
      "composer-draft-present"],
    ["BROWSER_ARENA_TERMS_GATE", "gate-terms", "terms-required"],
    ["ARENA_TERMS_GATE", "gate-terms", "terms-required"],
    ["BROWSER_ARENA_SNAPSHOT_INVALID", "arena-snapshot-restore",
      "invalid-request"],
    ["BROWSER_ARENA_SECTION_UNKNOWN", "arena-section-unknown",
      "owner-choice-required"]
  ]
  test("allowlist, guidance, CLI next step and monitor pinpoint", () => {
    for (const [code, innerStage, cause] of cases) {
      const error = new Error(`${code}: detail`)
      expect(isAllowlistedFailureCode(code), code).toBe(true)
      expect(safeFailure(error), code).toBe(code)
      expect(siteGuidance(code, "arena", error), code)
        .toContain(innerStage)
      expect(nextStepForCode(code), code).toContain(innerStage)
      expect(BUG_INNER_STAGES, code).toContain(innerStage)
      const event = sanitizeBugEvent({ site: "arena",
        operation: "chat", stage: "chat-turn", outcome: "failed",
        error, retry: { dispatched: false } })
      expect(event.detail.cause, code).toBe(cause)
      expect(event.detail.innerStage, code).toBe(innerStage)
      expect(event.detail.nextAction, code)
        .not.toBe("check-site-tab-manually")
    }
  })

  test("producers stamp exact innerStage and nextStep", () => {
    const section = (() => {
      try { arenaSection("bogus") } catch (error) { return error }
    })()
    expect(section.message).toContain("BROWSER_ARENA_SECTION_UNKNOWN")
    expect(section.innerStage).toBe("arena-section-unknown")
    expect(section.nextStep).toContain("listed Arena section")
    const snapshot = (() => {
      try { ArenaSectionSwitcher.restore(null) }
      catch (error) { return error }
    })()
    expect(snapshot.message)
      .toContain("BROWSER_ARENA_SNAPSHOT_INVALID")
    expect(snapshot.innerStage).toBe("arena-snapshot-restore")
    expect(snapshot.nextStep).toContain("not trusted")
  })

  test("provider response keeps code, 409 and guidance", async () => {
    const original = BrowserRuntime.prototype.chatTurn
    BrowserRuntime.prototype.chatTurn = async () => {
      throw Object.assign(
        new Error("BROWSER_MODEL_IDENTITY_DRIFT: toggles drifted"),
        { innerStage: "deepseek-verify-selection",
          notDispatched: true })
    }
    const hooks = await defineBrowserProvider("deepseek")(
      {}, { existingBrowser: false })
    try {
      const loader = await hooks.auth.loader(async () => (
        { type: "oauth", access: newProfileId(),
          refresh: "browser:deepseek" }))
      const response = await loader.fetch(
        "https://multiverse-browser.invalid/v1/chat/completions",
        { method: "POST", body: JSON.stringify({ model: "current",
          messages: [{ role: "user", content: "hi" }] }) })
      expect(response.status).toBe(409)
      const payload = await response.json()
      expect(payload.error.code).toBe("BROWSER_MODEL_IDENTITY_DRIFT")
      expect(payload.error.message)
        .toContain("deepseek-verify-selection")
      expect(payload.error.dispatch_attempted).toBe(false)
    } finally {
      BrowserRuntime.prototype.chatTurn = original
      await hooks.dispose()
    }
  })
})

describe("K28-1 repair-boundary write failure keeps the repair item", () => {
  test("marker repair resumes first after a failed boundary write", async () => {
    const root = await mkdtemp(join(tmpdir(), "mr-cycle29-"))
    const store = new CheckpointStore(
      { root, clock: () => 1_700_000_000_000 })
    const runtime = new BrowserRuntime("gemma",
      { captchaWaitMs: 5_000 })
    runtime.checkpointStore = store
    runtime.stallClock = () => 1_700_000_000_000
    runtime.stallSleep = async () => {}
    runtime.catalogueFor = async () =>
      new Map([["ui-model-x",
        { id: "ui-model-x", name: "Model X", value: null }]])
    const state = { answers: [], composerValue: "" }
    const node = () => ({
      isContentEditable: false,
      get value() { return state.composerValue },
      set value(v) { state.composerValue = v },
      get innerText() { return state.composerValue },
      set innerText(v) { state.composerValue = v },
      matches: () => false, getAttribute: () => null,
      closest: () => null, dispatchEvent: () => true,
      getBoundingClientRect: () =>
        ({ width: 400, height: 40, left: 0, top: 0,
          right: 400, bottom: 40 })
    })
    const locator = (selector) => {
      const self = {
        filter: () => self, first: () => self,
        nth: (i) => locator(selector).__nth(i),
        count: async () => selector.includes("chat-markdown")
          ? state.answers.length : 1,
        isEditable: async () => true, isEnabled: async () => true,
        click: async () => {
          if (selector.includes("Start a new chat")) {
            state.answers = []; state.composerValue = ""
          }
        },
        waitFor: async () => {}, focus: async () => {},
        fill: async (text) => { state.composerValue = text },
        getAttribute: async () => null, innerText: async () => "",
        evaluate: async (fn, arg) => fn(node(), arg),
        evaluateAll: async (fn, arg) => {
          if (selector.includes("chat-markdown"))
            return fn(state.answers.map(
              (text) => ({ innerText: text })), arg)
          return fn([], arg)
        },
        locator: () => locator("nested"),
        __nth: (i) => ({ ...locator(selector),
          innerText: async () => state.answers[i] ?? "",
          locator: () => locator("nested") })
      }
      return self
    }
    const page = {
      url: () => "https://gemmaai.online/chat",
      isClosed: () => false, bringToFront: async () => {},
      close: async () => {}, keyboard: { press: async () => {} },
      context: () => ({ newPage: async () => page, pages: () => [] }),
      evaluate: async (_fn, arg) =>
        typeof arg === "string" && arg.includes("recaptcha")
          ? false : null,
      locator
    }
    runtime.connectedPage = async () => page
    runtime.turnPreflight = async () => ({ ok: true, code: null,
      dispatched: false, resumable: true, automaticRetry: false,
      checks: [] })
    // Fail exactly the repair-boundary checkpoint write once.
    const realBoundary = runtime.recordCheckpointBoundary
      .bind(runtime)
    let failRepairBoundary = true
    runtime.recordCheckpointBoundary =
      async (profile, identity, entry, keys, options) => {
        if (failRepairBoundary
            && options?.event === "tool-call-repair") {
          failRepairBoundary = false
          throw Object.assign(
            new Error("BROWSER_CHECKPOINT_CONFLICT: injected"),
            { innerStage: "checkpoint-cas",
              nextStep: "do not resend this turn" })
        }
        return realBoundary(profile, identity, entry, keys, options)
      }
    const sends = []
    runtime.sendTurn = async (_page, options) => {
      await options.beforeSubmit?.()
      sends.push(options.prompt)
      options.onSubmit?.()
      const text = sends.length === 1
        ? "[[MAXROUTER_TOOL_CALL]]\n{bad json\n[[/MAXROUTER_TOOL_CALL]]"
        : "repaired final answer"
      state.answers.push(text)
      return text
    }
    const request = { model: "ui-model-x",
      messages: [{ role: "user", content: "repair task" }],
      tools: [{ type: "function", function: {
        name: "read_file", description: "Read one file.",
        parameters: { type: "object",
          properties: { path: { type: "string" } },
          required: ["path"], additionalProperties: false } } }] }
    const scope = { key: "session-1", agent: digest("coding-agent") }
    const profile = randomUUID()
    try {
      const error = await runtime.chatTurn(
        profile, request, undefined, scope)
        .then(() => null, (caught) => caught)
      expect(sends).toHaveLength(1)
      expect(error?.message).toContain("BROWSER_CHECKPOINT_CONFLICT")
      expect(error.resumable).toBe(true)
      expect(error.dispatchAttempted).toBe(true)
      expect(error.automaticRetry).toBe(false)
      // Resume the exact same turn: the retained marker-repair
      // item dispatches first — the original host prompt is not
      // resent and the repair is not skipped.
      const result = await runtime.chatTurn(
        profile, request, undefined, scope)
      expect(sends).toHaveLength(2)
      expect(sends[1]).not.toBe(sends[0])
      expect(sends[1].toLowerCase()).toContain("tool")
      expect(result.text).toBe("repaired final answer")
    } finally {
      await runtime.dispose().catch(() => {})
      await rm(root, { recursive: true, force: true })
    }
    // Two full chatTurn passes (failed boundary write, then the
    // resumed repair dispatch) legitimately exceed the runner's
    // 5s default under load; declare the bound explicitly like
    // the other multi-turn fixtures instead of timing out.
  }, 30_000)
})
