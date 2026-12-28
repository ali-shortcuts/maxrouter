// Bug hunt cycle 57 regression (monitor/doctor/guidance, H56-7..12):
// dispatch truth, exact-diagnosis fields and default-account
// selection were read from only some bags/spellings, so a stale
// not-dispatched claim, a detail-bag quota/identity/version stamp,
// two active accounts, or a failed bridge result could still file
// or print false-green resend/ready guidance. Every bag/spelling
// now merges most-severe-wins, the stage adapter preserves the
// exact fields, dedupe identity includes operation/identityField,
// ambiguous defaults fail closed with the selector next step, and
// guidance reflects ok/dispatch truth exactly.
// Fixture evidence only, no website traffic.
import { describe, test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dispatchRiskOf, nextStepForCode, formatCliError,
  provenNotDispatched } from "../../src/browser/cli-errors.mjs"
import { sanitizeBugEvent, sanitizeTurnEvent, sanitizedBugRecord,
  appendBugEvent, appendBugRecord, readBugEvents }
  from "../../src/browser/bug-monitor.mjs"
import { accountsReadiness } from "../../src/doctor.mjs"
import { existingBrowserResultGuidance }
  from "../../src/browser/existing-browser-guidance.mjs"

const err = (stamps = {}) =>
  Object.assign(new Error("BROWSER_RATE_LIMITED"),
    { innerStage: "guest-quota-gate" }, stamps)

describe("H56-7 cli-errors dispatch merge reads every bag/spelling", () => {
  const hard = [
    ["detail dispatched", { detail: { dispatched: true } }],
    ["detail state dispatched",
      { detail: { dispatchedState: "dispatched" } }],
    ["retry dispatched", { retry: { dispatched: true } }],
    ["nested detail retry", { detail: { retry: { dispatched: true } } }],
    ["counts sends", { counts: { sends: 1 } }],
    ["counts chatPosts", { counts: { chatPosts: 2 } }],
    ["top sends", { sends: 1 }],
    ["error bag", { error: { dispatched: true } }],
    ["cause dispatched", { cause: err({ dispatched: true }) }],
    ["cause counts sends", { cause: err({ counts: { sends: 1 } }) }],
    ["cause of cause",
      { cause: err({ cause: err({ dispatched: true }) }) }],
    ["notDispatched false in detail",
      { detail: { notDispatched: false } }]
  ]
  const uncertain = [
    ["retry state unknown", { retry: { dispatchState: "unknown" } }],
    ["detail dispatchUncertain", { detail: { dispatchUncertain: true } }],
    ["retry safety unsafe", { retry: { safety: "unsafe" } }],
    ["cause unknown", { cause: err({ dispatchState: "unknown" }) }],
    ["detail state unknown beside proven false",
      { detail: { dispatchedState: "unknown" } }]
  ]
  test("hard stamp in any bag beats a stale dispatched:false", () => {
    for (const [label, stamps] of hard) {
      const error = err({ dispatched: false, ...stamps })
      expect(dispatchRiskOf(error, "BROWSER_RATE_LIMITED"), label)
        .toBe("dispatched")
      expect(provenNotDispatched(error), label).toBe(false)
      const step = nextStepForCode("BROWSER_RATE_LIMITED", error,
        "guest-quota-gate")
      expect(step, label).toContain("do not resend this turn")
      expect(step, label).toContain("inner stage guest-quota-gate")
      expect(step, label).not.toContain("wait for the limit to reset")
    }
  })
  test("uncertain stamp in any bag beats a stale dispatched:false", () => {
    for (const [label, stamps] of uncertain) {
      const error = err({ dispatched: false, ...stamps })
      expect(dispatchRiskOf(error, "BROWSER_RATE_LIMITED"), label)
        .toBe("unknown")
      expect(nextStepForCode("BROWSER_RATE_LIMITED", error), label)
        .toContain("do not resend this turn")
    }
  })
  test("proven not-dispatched in any bag keeps retry guidance", () => {
    for (const stamps of [{ dispatched: false },
      { retry: { dispatched: false } },
      { detail: { dispatchState: "not-dispatched" } },
      { cause: err({ notDispatched: true }) }]) {
      const error = err(stamps)
      expect(dispatchRiskOf(error, "BROWSER_RATE_LIMITED")).toBeNull()
      expect(provenNotDispatched(error)).toBe(true)
      expect(nextStepForCode("BROWSER_RATE_LIMITED", error))
        .toContain("wait for the limit to reset")
    }
    // Canonical stored-particle placeholders alone are not explicit
    // uncertain stamps (monitor merge parity).
    expect(dispatchRiskOf(err({ retry: { dispatched: null } }),
      "BROWSER_RATE_LIMITED")).toBeNull()
    expect(dispatchRiskOf(err({ detail: { dispatchedState: "unknown" } }),
      "BROWSER_RATE_LIMITED")).toBeNull()
    // A cause cycle cannot hang the merge.
    const cyclic = err({ dispatched: false })
    cyclic.cause = cyclic
    expect(dispatchRiskOf(cyclic, "BROWSER_RATE_LIMITED")).toBeNull()
  })
  test("formatCliError never prints resend guidance for a counted send", () => {
    const text = formatCliError(
      err({ dispatched: false, counts: { chatPosts: 1 } }),
      { fallbackCode: "BROWSER_RATE_LIMITED", generic: "rate limited" })
    expect(text).toContain("do not resend this turn")
    expect(text).toContain("guest-quota-gate")
  })
})

describe("H56-8 monitor merge counts sends/chatPosts and error.cause", () => {
  const chat = (extra = {}) => sanitizeBugEvent({ site: "arena",
    operation: "chat", stage: "chat-turn", outcome: "failed",
    error: err(), retry: { dispatched: false }, ...extra })
  const expectDispatched = (event, label) => {
    expect(event.retry.dispatched, label).toBe(true)
    expect(event.retry.safety, label).toBe("unsafe")
    expect(event.detail.dispatchedState, label).toBe("dispatched")
    expect(event.detail.nextAction, label)
      .toBe("do-not-resend-check-site-tab")
    expect(event.detail.innerStage, label).toBe("guest-quota-gate")
  }
  test("counted sends/chatPosts in any counts bag are hard dispatch", () => {
    expectDispatched(chat({ counts: { sends: 2 } }), "event counts sends")
    expect(chat({ counts: { sends: 2 } }).counts.dispatchCount).toBe(2)
    expectDispatched(chat({ counts: { chatPosts: 1 } }),
      "event counts chatPosts")
    expectDispatched(chat({ error: err({ counts: { sends: 1 } }) }),
      "error counts sends")
    expectDispatched(chat({ detail: { counts: { chatPosts: 1 } } }),
      "detail counts chatPosts")
    expectDispatched(chat({ sends: 1 }), "top sends")
    // Zero tallies prove nothing either way.
    const zero = chat({ counts: { sends: 0, chatPosts: 0 } })
    expect(zero.retry.dispatched).toBe(false)
    expect(zero.detail.nextAction).toBe("wait-then-retry-manually")
  })
  test("error.cause stamps merge most-severe-wins", () => {
    expectDispatched(chat({ error: err({ dispatched: false,
      cause: err({ dispatched: true }) }) }), "cause dispatched")
    expectDispatched(chat({ error: err({ dispatched: false,
      cause: err({ counts: { chatPosts: 1 } }) }) }), "cause counted")
    const unknown = chat({ error: err({ dispatched: false,
      cause: err({ dispatchState: "unknown" }) }) })
    expect(unknown.retry.dispatched).toBeNull()
    expect(unknown.retry.safety).toBe("unsafe")
    expect(unknown.detail.nextAction)
      .toBe("do-not-resend-check-site-tab")
    const cyclic = err({ dispatched: false })
    cyclic.cause = cyclic
    expect(chat({ error: cyclic }).retry.dispatched).toBe(false)
  })
})

describe("H56-9 stage adapter preserves auth/quota/identity/version", () => {
  test("detail-bag fields name the exact cause, not a generic login", () => {
    const event = sanitizedBugRecord("gemma", {
      step: "chat-dispatch", outcome: "failed",
      code: "BROWSER_LOGIN_REQUIRED",
      detail: { authState: "guest-quota", quotaGate: "guest",
        guestQuotaGate: true, innerStage: "guest-quota-gate",
        identityField: "x-opencode-session",
        extensionVersion: "0.7", hostVersion: "0.8",
        clientVersion: "0.8" } })
    expect(event.detail.authState).toBe("guest-quota")
    expect(event.detail.quotaGate).toBe("guest")
    expect(event.detail.guestQuotaGate).toBe(true)
    expect(event.detail.identityField).toBe("x-opencode-session")
    expect(event.detail.extensionVersion).toBe("0.7")
    expect(event.detail.hostVersion).toBe("0.8")
    expect(event.detail.clientVersion).toBe("0.8")
    expect(event.detail.innerStage).toBe("guest-quota-gate")
    expect(event.detail.cause).toBe("quota")
    expect(event.detail.nextAction).toBe("sign-in-manually-in-site-tab")
    expect(event.detail.causeChain.identityField)
      .toBe("x-opencode-session")
    expect(event.detail.causeChain.quotaGate).toBe("guest")
  })
  test("top-level and error-bag identity/version survive too", () => {
    const top = sanitizedBugRecord("arena", {
      step: "chat-dispatch", outcome: "failed",
      code: "BROWSER_INVALID_CONVERSATION",
      identityField: "conversation_id", extensionVersion: "0.7" })
    expect(top.detail.identityField).toBe("conversation_id")
    expect(top.detail.extensionVersion).toBe("0.7")
    const viaError = sanitizedBugRecord("arena", {
      step: "chat-dispatch", outcome: "failed",
      code: "BROWSER_INVALID_CONVERSATION",
      error: { identityField: "x-maxrouter-agent-scope",
        hostVersion: "0.8" } })
    expect(viaError.detail.identityField).toBe("x-maxrouter-agent-scope")
    expect(viaError.detail.hostVersion).toBe("0.8")
    // Invalid values still drop to the closed shape, never echo.
    const forged = sanitizedBugRecord("arena", {
      step: "chat-dispatch", outcome: "failed",
      code: "BROWSER_INVALID_CONVERSATION",
      detail: { identityField: "session=secret",
        extensionVersion: "9.9.9-beta" } })
    expect(forged.detail.identityField ?? null).toBeNull()
    expect(forged.detail.extensionVersion ?? null).toBeNull()
    expect(JSON.stringify(forged)).not.toContain("secret")
  })
  test("turn adapter preserves the same exact fields", () => {
    const event = sanitizeTurnEvent({ site: "gemma",
      step: "turn-error", outcome: "error",
      errorClass: "BROWSER_LOGIN_REQUIRED",
      detail: { authState: "guest-quota", quotaGate: "guest",
        guestQuotaGate: true, identityField: "x-opencode-session-id",
        extensionVersion: "0.7" } })
    expect(event.detail.authState).toBe("guest-quota")
    expect(event.detail.quotaGate).toBe("guest")
    expect(event.detail.identityField).toBe("x-opencode-session-id")
    expect(event.detail.extensionVersion).toBe("0.7")
  })
})

describe("H56-10 dedupe never merges distinct operation/identityField", () => {
  test("stage records differing only by identityField stay separate", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c57-"))
    try {
      const record = (identityField) => ({ step: "chat-dispatch",
        outcome: "failed", code: "BROWSER_INVALID_CONVERSATION",
        identityField })
      await appendBugRecord("arena", record("conversation_id"), { root })
      await appendBugRecord("arena", record("conversation_id"), { root })
      await appendBugRecord("arena",
        record("x-opencode-session"), { root })
      const { events } = await readBugEvents({ root })
      expect(events).toHaveLength(2)
      expect(events.map((event) => event.detail.identityField).sort())
        .toEqual(["conversation_id", "x-opencode-session"])
      expect(events.find((event) =>
        event.detail.identityField === "conversation_id")
        .detail.repeatCount).toBe(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  test("direct appends differing only by operation stay separate", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c57-"))
    try {
      const input = (operation) => ({ site: "arena", operation,
        stage: "chat-turn", outcome: "failed", error: err(),
        retry: { dispatched: false },
        detail: { dedupe: true, fingerprint: "a".repeat(64),
          flowKey: "0123456789abcdef",
          innerStage: "guest-quota-gate" } })
      await appendBugEvent(input("chat"), { root })
      await appendBugEvent(input("chat"), { root })
      await appendBugEvent(input("discovery"), { root })
      const { events } = await readBugEvents({ root })
      expect(events).toHaveLength(2)
      expect(events.map((event) => event.operation).sort())
        .toEqual(["chat", "discovery"])
      expect(events.find((event) => event.operation === "chat")
        .detail.repeatCount).toBe(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  test("fingerprints differ by operation and identityField", () => {
    const base = { step: "chat-dispatch", outcome: "failed",
      code: "BROWSER_INVALID_CONVERSATION" }
    const a = sanitizedBugRecord("arena",
      { ...base, identityField: "conversation_id" })
    const b = sanitizedBugRecord("arena",
      { ...base, identityField: "x-opencode-session" })
    expect(a.detail.fingerprint).not.toBe(b.detail.fingerprint)
    const discovery = sanitizedBugRecord("arena",
      { ...base, step: "model-discovery",
        identityField: "conversation_id" })
    expect(discovery.operation).toBe("discovery")
    expect(discovery.detail.fingerprint)
      .not.toBe(a.detail.fingerprint)
  })
})

describe("H56-11 doctor ambiguous default accounts fail closed", () => {
  const readyMap = { chatReady: true, pickerReady: true, missing: [],
    error: null }
  const account = (index, extra = {}) => ({
    accountId: `acct-0000000${index}`, index, label: `Account ${index}`,
    enabled: true, state: "connected", ...extra })
  test("two active accounts: neither is default, selector named", () => {
    const list = accountsReadiness({ site: "gemma", mapping: readyMap,
      accounts: [account(1, { isActive: true }),
        account(2, { isActive: true })] })
    expect(list).toHaveLength(2)
    for (const entry of list) {
      expect(entry.account.isDefault).toBe(false)
      expect(entry.account.ambiguousDefault).toBe(true)
      expect(entry.account.activeAccountCount).toBe(2)
      expect(entry.toolCall).toMatchObject({ advertised: false,
        reason: "ambiguous-default-account" })
      expect(entry.toolCall.detail)
        .toContain("inner stage account-default-selection")
      expect(entry.nextAction.id).toBe("select-account-explicitly")
      expect(entry.nextAction.steps.join(" "))
        .toContain(`account: "${entry.account.accountId}"`)
      expect(entry.nextAction.steps.join(" "))
        .toContain("exactly one account active")
    }
  })
  test("exactly one active account keeps the default projection", () => {
    const list = accountsReadiness({ site: "gemma", mapping: readyMap,
      accounts: [account(1, { isActive: true }),
        account(2, { isActive: false })] })
    expect(list[0].account.isDefault).toBe(true)
    expect(list[1].account.isDefault).toBe(false)
    expect(list[0].toolCall.reason).not.toBe("ambiguous-default-account")
    expect(list[1].nextAction.id).not.toBe("select-account-explicitly")
  })
  test("no active account among several also fails closed", () => {
    const list = accountsReadiness({ site: "gemma", mapping: readyMap,
      accounts: [account(1, { isActive: false }),
        account(2, { isActive: false })] })
    for (const entry of list) {
      expect(entry.account.isDefault).toBe(false)
      expect(entry.toolCall.reason).toBe("ambiguous-default-account")
      expect(entry.nextAction.id).toBe("select-account-explicitly")
    }
  })
})

describe("H56-12 guidance reflects ok/dispatch truth exactly", () => {
  test("failed or dispatched results are never ready/connected", () => {
    const dispatched = existingBrowserResultGuidance("state",
      { ok: false, siteId: "arena", state: "ready", dispatched: true,
        error: "BROWSER_UI_TIMEOUT", innerStage: "op-deadline" })
    expect(dispatched).toContain("Do not resend this turn")
    expect(dispatched).toContain("BROWSER_UI_TIMEOUT")
    expect(dispatched).toContain("inner stage op-deadline")
    expect(dispatched).not.toContain("tab is ready")
    const counted = existingBrowserResultGuidance("state",
      { ok: true, siteId: "gemma", state: "rate-limited",
        counts: { chatPosts: 1 } })
    expect(counted).toContain("Do not resend this turn")
    expect(counted).not.toContain("Nothing was dispatched")
    const unknown = existingBrowserResultGuidance("state",
      { ok: true, siteId: "arena", state: "ready",
        retry: { dispatchState: "unknown" } })
    expect(unknown).toContain("dispatch state is unknown")
    expect(unknown).not.toContain("tab is ready")
    const failed = existingBrowserResultGuidance("ping",
      { ok: false, state: "ready", error: "EXISTING_BROWSER_TIMEOUT" })
    expect(failed).toContain("did not succeed")
    expect(failed).toContain("EXISTING_BROWSER_TIMEOUT")
    expect(failed).toContain("not proven ready")
    expect(failed).not.toContain("Connected")
    expect(failed).not.toContain("the the site")
  })
  test("ready needs ok:true; nothing-dispatched needs proof", () => {
    const unproven = existingBrowserResultGuidance("state",
      { siteId: "arena", state: "ready" })
    expect(unproven).toContain("not proven ready")
    expect(unproven).toContain("existing-browser state arena")
    const ready = existingBrowserResultGuidance("state",
      { ok: true, siteId: "arena", state: "ready" })
    expect(ready).toContain("tab is ready")
    const quota = existingBrowserResultGuidance("state",
      { ok: true, siteId: "gemma", state: "rate-limited" })
    expect(quota).toContain("usage quota is reached")
    expect(quota).not.toContain("Nothing was dispatched")
    const quotaProven = existingBrowserResultGuidance("state",
      { ok: true, siteId: "gemma", state: "rate-limited",
        dispatched: false })
    expect(quotaProven).toContain("Nothing was dispatched")
    const manual = existingBrowserResultGuidance("state",
      { ok: true, siteId: "arena", state: "login-required",
        guidance: "manual-sign-in" })
    expect(manual).toContain("Sign in yourself")
  })
})
