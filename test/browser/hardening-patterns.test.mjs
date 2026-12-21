import { test, expect } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  structuralFingerprint, validFingerprint, diffStructuralSnapshots,
  classifyFailure, FAILURE_CLASSES, RETRY_GUIDANCE,
  validateLocatorProposal, LOCATOR_ISSUE_CODES
} from "../../src/browser/hardening.mjs"
import { compactSnifferDetail } from "../../src/browser/ui.mjs"
import { appendDiagnosticsLog } from "../../src/browser/diagnostics.mjs"
import { classifyStall } from "../../src/browser/stall.mjs"

const snap = (over = {}) => ({
  stage: "send", code: "BROWSER_LAYOUT_CHANGED",
  viewport: { width: 1280, height: 800 },
  counts: { composer: 1, send: 1, assistant: 2, busy: 0, error: 0 },
  challenge: false,
  composer: { tag: "textarea", name: "prompt", placeholderPresent: true, editable: true },
  buttons: [
    { role: "button", label: "Send", type: "submit", testid: null, disabled: false, w: 36, h: 36, pos: "right" },
    { role: "button", label: "Tools", type: "button", testid: null, disabled: false, w: 80, h: 36, pos: "left" }
  ],
  ...over
})

test("fingerprint is order/stage/viewport/1px-reflow invariant, shape sensitive", () => {
  const a = snap()
  const b = snap({
    stage: "other", code: "BROWSER_UI_TIMEOUT",
    viewport: { width: 900, height: 600 },
    buttons: [...a.buttons].reverse().map((x) => ({ ...x, w: x.w + 1 }))
  })
  expect(structuralFingerprint(a)).toBe(structuralFingerprint(b))
  expect(validFingerprint(structuralFingerprint(a))).toBe(true)
  const drifted = snap({ counts: { ...a.counts, send: 0 } })
  expect(structuralFingerprint(drifted)).not.toBe(structuralFingerprint(a))
  // Unsanitized junk never reaches the hash input as identity: a
  // non-token label canonicalizes to null, same as no label.
  const junk = snap({ buttons: [{ ...a.buttons[0], label: "SECRET PROMPT <script>" }, a.buttons[1]] })
  const noLabel = snap({ buttons: [{ ...a.buttons[0], label: null }, a.buttons[1]] })
  expect(structuralFingerprint(junk)).toBe(structuralFingerprint(noLabel))
})

test("diff names bounded drift without echoing unsanitized text", () => {
  const before = snap()
  const after = snap({
    counts: { ...before.counts, send: 0 },
    composer: { ...before.composer, editable: false },
    buttons: [before.buttons[1],
      { role: "button", label: "Ask", type: "submit", testid: null, disabled: true, w: 64, h: 36, pos: "right" },
      { role: "button", label: "SECRET-CHAT-TITLE https://x.invalid", type: "button", testid: null, disabled: false, w: 64, h: 36, pos: "above" }]
  })
  const diff = diffStructuralSnapshots(before, after)
  expect(diff.changed).toBe(true)
  expect(diff.countsChanged).toEqual(["send"])
  expect(diff.composerChanged).toBe(true)
  expect(diff.buttonsAdded).toEqual(["Ask"])
  expect(diff.buttonsRemoved).toEqual(["Send"])
  expect(JSON.stringify(diff)).not.toContain("SECRET")
  expect(diffStructuralSnapshots(before, snap()).changed).toBe(false)
})

test("compact detail and diagnostics log carry only a valid fingerprint", async () => {
  const snapshot = snap()
  snapshot.fingerprint = structuralFingerprint(snapshot)
  expect(compactSnifferDetail(snapshot)).toContain(`fp=${snapshot.fingerprint.slice(0, 8)}`)
  expect(compactSnifferDetail({ ...snapshot, fingerprint: "SECRET" }))
    .not.toContain("SECRET")
  const root = await mkdtemp(join(tmpdir(), "maxrouter-hardening-"))
  try {
    let path = await appendDiagnosticsLog("duckai", snapshot, { root })
    let entry = JSON.parse((await readFile(path, "utf8")).trim())
    expect(entry.fingerprint).toBe(snapshot.fingerprint)
    path = await appendDiagnosticsLog("duckai",
      { ...snapshot, fingerprint: "not-a-hash-SECRET" }, { root })
    entry = JSON.parse((await readFile(path, "utf8")).trim().split("\n").at(-1))
    expect(entry.fingerprint).toBeNull()
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("failure taxonomy: deterministic never retries unchanged", () => {
  for (const code of ["BROWSER_LAYOUT_CHANGED", "BROWSER_ACCESS_DENIED",
    "BROWSER_TOOL_ARGUMENTS_INVALID", "BROWSER_SOMETHING_NEW", "garbage"]) {
    const verdict = classifyFailure(new Error(`${code}: detail`),
      { dispatchState: "not-dispatched" })
    expect(verdict.failureClass).toBe("deterministic")
    expect(verdict.retryGuidance).toBe("never-retry-unchanged")
    expect(verdict.automaticRetry).toBe(false)
  }
  expect(classifyFailure("garbage").code).toBe("BROWSER_OPERATION_FAILED")
})

test("failure taxonomy: transient only before dispatch, human waits, uncertain reconciles", () => {
  expect(classifyFailure("BROWSER_UI_TIMEOUT", { dispatchState: "not-dispatched" }))
    .toMatchObject({ failureClass: "transient", retryGuidance: "explicit-later-attempt-only" })
  // Same code after a confirmed dispatch is not a resendable turn.
  expect(classifyFailure("BROWSER_UI_TIMEOUT", { dispatchState: "dispatched" }).failureClass)
    .toBe("deterministic")
  expect(classifyFailure("BROWSER_CAPTCHA_REQUIRED", { dispatchState: "not-dispatched" }))
    .toMatchObject({ failureClass: "human-required", retryGuidance: "wait-for-human" })
  // Uncertainty outranks challenge and bogus dispatch states fail closed.
  for (const dispatchState of ["uncertain", "uncertain-typo", undefined]) {
    const verdict = classifyFailure(
      Object.assign(new Error("BROWSER_CAPTCHA_REQUIRED"), { challengeWaiting: true }),
      { dispatchState })
    expect(verdict).toMatchObject({
      failureClass: "uncertain-dispatch",
      retryGuidance: "reconcile-from-evidence",
      requiresReconciliation: true, automaticRetry: false
    })
  }
  expect(classifyFailure("BROWSER_TURN_UNCERTAIN", { dispatchState: "not-dispatched" }).failureClass)
    .toBe("uncertain-dispatch")
})

test("classifyStall surfaces the taxonomy additively, classes stay closed", () => {
  const verdict = classifyStall(new Error("BROWSER_RATE_LIMITED"),
    { dispatchState: "not-dispatched" })
  expect(verdict).toMatchObject({
    kind: "site-error", failureClass: "transient",
    retryGuidance: "explicit-later-attempt-only", automaticRetry: false
  })
  for (const code of ["BROWSER_CAPTCHA_REQUIRED", "BROWSER_LAYOUT_CHANGED",
    "BROWSER_UI_TIMEOUT", "BROWSER_TURN_UNCERTAIN"]) {
    const v = classifyStall(new Error(code), { dispatchState: "uncertain" })
    expect(FAILURE_CLASSES).toContain(v.failureClass)
    expect(RETRY_GUIDANCE).toContain(v.retryGuidance)
    expect(v.automaticRetry).toBe(false)
  }
})

test("locator proposal gate: semantic CSS passes, fragile/leaking shapes reject without echo", () => {
  const good = validateLocatorProposal({
    composer: 'textarea[aria-label="Message"]',
    send: 'button[type="submit"]',
    newChat: '[data-testid="new-chat"]',
    assistant: ".fixture-answer",
    modelTrigger: 'button[aria-haspopup="menu"]',
    modelOptions: '[role="menuitemradio"]'
  }, { uniqueSlots: ["composer", "send", "newChat", "modelTrigger"] })
  expect(good).toEqual({ ok: true, issues: [] })

  const bad = {
    composer: "*", send: "button", newChat: "div > button:nth-child(2)",
    assistant: '//div[contains(.,"SECRET ANSWER")]',
    busy: '[data-model-id="opaque-123"]',
    done: ".lowRs8AJr4CRGAgaWAlx",
    error: '[data-session-token="SECRET"]',
    modelTrigger: ".a, .b", modelOptions: "text=SECRET MODEL"
  }
  const verdict = validateLocatorProposal(bad,
    { uniqueSlots: ["composer", "send", "newChat", "modelTrigger"] })
  expect(verdict.ok).toBe(false)
  const codesFor = (slot) =>
    verdict.issues.filter((i) => i.slot === slot).map((i) => i.code)
  expect(codesFor("composer")).toContain("locator-universal")
  expect(codesFor("send")).toContain("locator-bare-tag")
  expect(codesFor("newChat")).toContain("locator-positional")
  expect(codesFor("assistant")).toContain("locator-xpath-or-text-engine")
  expect(codesFor("busy")).toContain("locator-opaque-model-attribute")
  expect(codesFor("done")).toContain("locator-hashed-class")
  expect(codesFor("error")).toContain("locator-credential-shaped")
  expect(codesFor("modelTrigger")).toContain("locator-ambiguous-union")
  expect(codesFor("modelOptions")).toContain("locator-xpath-or-text-engine")
  for (const issue of verdict.issues)
    expect(LOCATOR_ISSUE_CODES).toContain(issue.code)
  // Rejected values are never echoed into a report.
  expect(JSON.stringify(verdict)).not.toContain("SECRET")
  expect(JSON.stringify(verdict)).not.toContain("opaque-123")
  // Counted slots may union; non-objects and non-strings fail closed.
  expect(validateLocatorProposal({ assistant: ".a, .b" }).ok).toBe(true)
  expect(validateLocatorProposal(null).ok).toBe(false)
  expect(validateLocatorProposal({ send: 42 }).issues[0].code)
    .toBe("locator-not-a-string")
  expect(validateLocatorProposal({ send: null, composer: undefined }).ok).toBe(true)
  // CSS escapes are judged decoded: an escaped opaque attribute,
  // positional pseudo-class or credential name is the same locator
  // the browser would run, not a clean proposal.
  const escaped = validateLocatorProposal({
    busy: "[data-model\\-id]",
    send: "div:nth\\-child(2)",
    error: "[data-\\74 oken]"
  })
  const escapedCodes = (slot) =>
    escaped.issues.filter((i) => i.slot === slot).map((i) => i.code)
  expect(escapedCodes("busy")).toContain("locator-opaque-model-attribute")
  expect(escapedCodes("send")).toContain("locator-positional")
  expect(escapedCodes("error")).toContain("locator-credential-shaped")
})

test("arena candidate gate: complete evidence cannot pin a fragile locator", async () => {
  const { ARENA_CANDIDATE_EVIDENCE, evaluateArenaCandidateMapping, siteById } =
    await import("../../src/browser/sites.mjs")
  const bundle = {
    evidenceSource: "signed-in-owner-machine",
    evidence: Object.fromEntries(ARENA_CANDIDATE_EVIDENCE.map((n) => [n, true])),
    selectors: {
      composer: ".fixture-composer", send: "button:nth-child(3)",
      newChat: ".fixture-new-chat", assistant: ".fixture-answer",
      busy: ".fixture-busy", modelTrigger: ".fixture-trigger",
      modelOptions: '[data-model-id="opaque-123"]', modelIdAttribute: "text"
    }
  }
  const verdict = evaluateArenaCandidateMapping("Chat+Text", bundle)
  expect(verdict.readyForReviewedMapChange).toBe(false)
  expect(verdict.chatMapped).toBe(false)
  expect(verdict.dispatch).toBe("fail-closed")
  expect(verdict.rejected).toContain("locator:send:locator-positional")
  expect(verdict.rejected)
    .toContain("locator:modelOptions:locator-opaque-model-attribute")
  expect(JSON.stringify(verdict)).not.toContain("opaque-123")
  expect(siteById("arena").selectors).toEqual({})
})
