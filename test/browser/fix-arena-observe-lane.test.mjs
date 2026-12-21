import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { sanitizeBugEvent, sanitizeTurnEvent, sanitizedBugRecord } from "../../src/browser/bug-monitor.mjs"
import { optionsForSite } from "../../src/browser/config.mjs"
import { observeAuthenticatedSession, describeSessionObservation } from "../../src/browser/ui.mjs"
import {
  newProfileId, profilePath, readPreservedMappingProfile,
  rememberPreservedMappingProfile, forgetPreservedMappingProfile
} from "../../src/browser/profiles.mjs"

// Lane C (2026-12-21 reverify): Arena catalogueScope wiring,
// bug-monitor preservation/duplicates, Observe settle + gate naming +
// mapping precedence, preserved-profile reuse, docs honesty.

test("catalogueScope: Arena config passes through, other sites fail closed", () => {
  const prev = process.env.MAXROUTER_CONFIG_DIR
  process.env.MAXROUTER_CONFIG_DIR = join(tmpdir(), "maxrouter-no-such-config-dir")
  try {
    const arena = optionsForSite("arena", { catalogueScope: { mode: "Chat", modality: "Text" } })
    expect(arena.catalogueScope).toEqual({ mode: "Chat", modality: "Text" })
    expect(() => optionsForSite("duckai", { catalogueScope: { mode: "Chat", modality: "Text" } }))
      .toThrow(/catalogueScope is only valid for Arena/)
    expect(() => optionsForSite("arena", { catalogueScope: { mode: "Chat", modality: "Image" } }))
      .toThrow(/INVALID_BROWSER_OPTIONS/)
  } finally {
    if (prev === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = prev
  }
})

test("bug-monitor: section/dispatched/quota/http/challengeKind preserved from error", () => {
  const error = Object.assign(new Error("BROWSER_SITE_ERROR"), {
    httpStatus: 418, quotaGate: "guest", guestQuotaGate: true,
    challengeKind: "invisible-token", dispatchAttempted: true
  })
  const event = sanitizeBugEvent({
    site: "arena", operation: "chat", stage: "chat-turn", outcome: "failed",
    model: { label: "Max Router", section: "text", mode: "Chat", modality: "Text" },
    error, detail: {}
  })
  expect(event.model.section).toBe("text")
  expect(event.retry.dispatched).toBe(true)
  expect(event.detail.httpStatus).toBe(418)
  expect(event.detail.quotaGate).toBe("guest")
  expect(event.detail.guestQuotaGate).toBe(true)
  expect(event.detail.challengeKind).toBe("invisible-token")
})

test("bug-monitor: turn event keeps section + challengeKind + dispatched", () => {
  const event = sanitizeTurnEvent({
    site: "arena", step: "turn-error", outcome: "error", seq: 3,
    errorClass: "BROWSER_CAPTCHA_REQUIRED", challengeKind: "visible-interactive",
    section: "code", dispatched: false, httpStatus: 403, quotaGate: "limit"
  })
  expect(event.model.section).toBe("code")
  expect(event.detail.challengeKind).toBe("visible-interactive")
  expect(event.retry.dispatched).toBe(false)
  expect(event.detail.httpStatus).toBe(403)
  expect(event.detail.quotaGate).toBe("limit")
})

test("bug-monitor: chat-dispatch record never invents dispatched=true", () => {
  const failClosed = sanitizedBugRecord("arena", {
    step: "chat-dispatch", outcome: "fail-closed",
    code: "BROWSER_MAPPING_REQUIRED", dispatchCount: 0, section: "text"
  })
  expect(failClosed.retry.dispatched).toBe(false)
  expect(failClosed.model.section).toBe("text")
  const unknown = sanitizedBugRecord("duckai", {
    step: "chat-dispatch", outcome: "failed", code: "BROWSER_SITE_ERROR"
  })
  expect(unknown.retry.dispatched).toBeNull()
  const sent = sanitizedBugRecord("duckai", {
    step: "chat-dispatch", outcome: "failed", code: "BROWSER_SITE_ERROR",
    dispatchCount: 1, httpStatus: 418, challengeKind: "unknown"
  })
  expect(sent.retry.dispatched).toBe(true)
  expect(sent.detail.httpStatus).toBe(418)
  expect(sent.detail.challengeKind).toBe("unknown")
})

test("Observe settles promptly with BROWSER_MAPPING_REQUIRED, not 30 minutes", async () => {
  const helper = await confirmationPage({
    label: "Arena", mappingRequired: true, mappingObservation: "browser",
    validate: async () => ({ observed: { composer: true, send: true, newChat: false, picker: true, assistant: false, done: false, error: false, gate: "terms" } })
  })
  const origin = new URL(helper.url).origin
  const response = await fetch(helper.url, { method: "POST", headers: { origin } })
  expect(response.status).toBe(409)
  const text = await response.text()
  expect(text).toContain("BROWSER_MAPPING_REQUIRED")
  expect(text).toContain("Terms")
  await expect(Promise.race([
    helper.completion.then(() => "resolved", (e) => String(e.message).split(":")[0]),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 1000))
  ])).resolves.toBe("BROWSER_MAPPING_REQUIRED")
})

test("Observe names dialog/trial gates and never claims authenticated", () => {
  const dialog = describeSessionObservation(
    { composer: false, send: false, newChat: false, picker: false, gate: "dialog" },
    { authenticated: false })
  expect(dialog).toContain("dialog")
  expect(dialog).not.toContain("authenticated page")
  const trial = describeSessionObservation(
    { composer: false, send: false, newChat: false, picker: false, gate: "trial" },
    { authenticated: false })
  expect(trial.toLowerCase()).toContain("trial")
  expect(trial.toLowerCase()).toContain("do not")
})

test("observeAuthenticatedSession: hero email form is not a composer; dialog gate named", async () => {
  // Structural fake page: locator counts by selector shape.
  const counts = (selector) => {
    if (selector.includes("dialog")) return 1
    if (selector === "textarea") return 1
    return 0
  }
  const page = {
    locator: (selector) => ({
      filter: () => ({ count: async () => counts(selector) }),
      count: async () => counts(selector)
    }),
    evaluate: async () => ({ dialog: true, terms: false, trial: true, consent: false, heroForm: true, composer: false, send: false, newChat: false, picker: false })
  }
  const observed = await observeAuthenticatedSession(page)
  expect(observed.composer).toBe(false)
  expect(observed.gate).toBe("trial")
})

test("preserved mapping profile: remembered, reused, explicitly forgotten", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-mapping-profile-"))
  try {
    expect(await readPreservedMappingProfile("askai", { root })).toBeNull()
    const id = newProfileId()
    await profilePath("askai", id, { root })
    await rememberPreservedMappingProfile("askai", id, { root })
    expect(await readPreservedMappingProfile("askai", { root })).toBe(id)
    // Explicit delete removes marker and profile; reuse then finds none.
    await forgetPreservedMappingProfile("askai", { root, deleteProfile: true })
    expect(await readPreservedMappingProfile("askai", { root })).toBeNull()
    // A marker naming a deleted profile is not reused.
    await rememberPreservedMappingProfile("askai", id, { root })
    expect(await readPreservedMappingProfile("askai", { root })).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})
