import { describe, test, expect } from "bun:test"
import {
  siteById, selectorMap, CANDIDATE_MAPS, CANDIDATE_EVIDENCE_KEYS,
  evaluateCandidateMapping, evaluateCandidateDriverState
} from "../../src/browser/sites.mjs"
import { discoverUIModels } from "../../src/browser/ui.mjs"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"
import { G4FPlugin, T3ChatPlugin } from "../../index.mjs"
import {
  classifyBugError, classifyBugCode, sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"

// Scan lane C (G4F + T3 only): ground-truth fixtures, zero dispatch.
// No live site, no hCaptcha solving, no 429 retry: every shape below
// is a local fixture proving the gate/monitor names the stop exactly.

const evidenceFor = (site) => Object.fromEntries(
  CANDIDATE_EVIDENCE_KEYS[site].map((key) => [key, true]))
const locatorSpecs = (site, extra = []) => [
  ...CANDIDATE_MAPS[site].locators.map(
    ({ slot, role, label, scope, uniqueness }) =>
      ({ slot, role, label, scope, uniqueness })), ...extra]
const catalogue = (extra = {}) => ({
  entries: 122, selectable: 100, duplicateExact: 22,
  duplicateConflicting: 0,
  duplicateHandling: "dedupe-exact-fail-conflicting",
  disabledSemanticsProven: true, checkedSemanticsProven: true, ...extra
})
const g4fBundle = (extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: evidenceFor("g4f"),
  selectors: { ...CANDIDATE_MAPS.g4f.selectors },
  locators: locatorSpecs("g4f"), catalogue: catalogue(),
  challenge: { kind: "ai-dialog", state: "human-cleared",
    driverAction: "human-wait", dispatchedTurnResent: false },
  gates: { "ai-dialog": "human-cleared" }, ...extra
})
const T3_SELECTORS = {
  composer: "textarea#chat-input",
  send: 'button[type="submit"][aria-label="Send message"]',
  newChat: 'a[href="/"]', assistant: ".fixture-assistant-answer",
  busy: 'button[aria-label="Cancel message"]', error: 'div[role="alert"]',
  modelTrigger: 'button[aria-label^="Select model"]',
  modelOptions: '[role="option"]', modelIdAttribute: "text"
}
const t3Bundle = (extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: evidenceFor("t3-chat"), selectors: { ...T3_SELECTORS },
  locators: locatorSpecs("t3-chat", [
    { slot: "assistant", role: "group", label: "Assistant answer",
      scope: "thread surface", uniqueness: "counted" }]),
  catalogue: catalogue({ entries: 40, selectable: 38, duplicateExact: 2,
    groups: ["Favorites", "OpenAI"], showMoreState: "expanded" }),
  challenge: { kind: "invisible-hcaptcha", state: "human-cleared",
    driverAction: "human-wait", dispatchedTurnResent: false },
  gates: { "invisible-hcaptcha": "human-cleared",
    "rate-limit": "absent-proven" }, ...extra
})

describe("provider-as-model alias spellings never pass", () => {
  test("selectorMap rejects #provider aliases as the model picker", () => {
    const g4f = siteById("g4f")
    for (const alias of ["select#provider", "#provider:focus",
      '[id="provider"]', "select[id='provider']", ":is(#provider)"]) {
      expect(() => selectorMap(g4f, { modelSelect: alias }), alias)
        .toThrow("INVALID_SELECTORS")
    }
    for (const alias of ["select#model", '[id="model"]']) {
      expect(() => selectorMap(g4f, { providerSelect: alias }), alias)
        .toThrow("INVALID_SELECTORS")
    }
    // The reviewed pair itself still maps (chat stays fail-closed on
    // the missing assistant; discovery scope is the provider value).
    expect(selectorMap(g4f).modelSelect).toBe("#model")
    expect(selectorMap(g4f).providerSelect).toBe("#provider")
  })
  test("candidate gate rejects provider/model aliases and duplicate slots", () => {
    const alias = g4fBundle()
    alias.selectors = { ...alias.selectors, providerSelect: "select#model" }
    const aliasVerdict = evaluateCandidateMapping("g4f", alias)
    expect(aliasVerdict.readyForReviewedMapChange).toBe(false)
    expect(aliasVerdict.rejected.join(" ")).toContain("provider-as-model")
    const swapped = g4fBundle()
    swapped.selectors = { ...swapped.selectors, modelSelect: '[id="provider"]' }
    expect(evaluateCandidateMapping("g4f", swapped).rejected.join(" "))
      .toContain("provider-as-model")
    // One element cannot be two controls: identical selector strings
    // across distinct slots are ambiguity, never a ready bundle.
    for (const [site, bundle, patch] of [
      ["g4f", g4fBundle(), { send: "#userInput" }],
      ["g4f", g4fBundle(), { turnAnswer: "section.chat-body > div.message" }],
      ["t3-chat", t3Bundle(), { assistant: "textarea#chat-input" }],
      ["t3-chat", t3Bundle(),
        { modelOptions: 'button[aria-label^="Select model"]' }]
    ]) {
      bundle.selectors = { ...bundle.selectors, ...patch }
      const verdict = evaluateCandidateMapping(site, bundle)
      expect(verdict.readyForReviewedMapChange, site).toBe(false)
      expect(verdict.rejected.join(" "), site)
        .toContain("selector-duplicate")
    }
  })
})

describe("candidate driver state is exact, never await on unproven", () => {
  const perfectG4f = { composerCount: 1, sendCount: 1, newChatCount: 1,
    catalogueSelectable: 100, duplicateConflicting: 0,
    providerValue: "auto", modelSource: "model", dialogPresent: false }
  const perfectT3 = { composerCount: 1, sendCount: 1, newChatCount: 1,
    catalogueSelectable: 38, duplicateConflicting: 0,
    modelSource: "model", pickerGroupsComplete: true,
    challengeState: "absent-proven", rateLimitState: "absent-proven" }
  test("fully proven observations await the reviewed map, zero dispatch", () => {
    for (const [site, observation] of [["g4f", perfectG4f],
      ["t3-chat", perfectT3]]) {
      const verdict = evaluateCandidateDriverState(site, observation)
      expect(verdict.action, site).toBe("await-reviewed-production-map")
      expect(verdict.reasons, site).toEqual([])
      expect(verdict.canDispatch).toBe(false)
      expect(verdict.resendAllowed).toBe(false)
    }
  })
  test("empty and partial observations stop-report naming the gaps", () => {
    for (const site of ["g4f", "t3-chat"]) {
      const verdict = evaluateCandidateDriverState(site, {})
      expect(verdict.action, site).toBe("stop-report")
      expect(verdict.reasons.join(" "), site).toContain("unproven")
      expect(verdict.canDispatch).toBe(false)
    }
    const partial = evaluateCandidateDriverState("g4f",
      { composerCount: 1, sendCount: 1, newChatCount: 1 })
    expect(partial.action).toBe("stop-report")
    expect(partial.reasons.join(" ")).toContain("catalogue")
    expect(partial.reasons.join(" ")).toContain("dialog")
    expect(partial.reasons.join(" ")).toContain("provider")
  })
  test("malformed observation values are unproven, never silently ok", () => {
    const cases = [
      ["g4f", { ...perfectG4f, duplicateConflicting: 0.5 },
        "duplicate-conflicting-unproven"],
      ["g4f", { ...perfectG4f, providerValue: "  auto  " },
        "provider-scope-unproven"],
      ["g4f", { ...perfectG4f, dialogPresent: "no" },
        "dialog-state-unproven"],
      ["t3-chat", { ...perfectT3, pickerGroupsComplete: "yes" },
        "grouped-picker-unproven"],
      ["t3-chat", { ...perfectT3, challengeState: "cleared" },
        "challenge-state-unproven"],
      ["t3-chat", { ...perfectT3, dispatchedTurnState: "sent" },
        "dispatched-turn-state-unproven"],
      ["t3-chat", { ...perfectT3, modelSource: "catalogue" },
        "model-source-unproven"],
      ["g4f", { ...perfectG4f, composerCount: "1" },
        "composer-count-unproven"]
    ]
    for (const [site, observation, reason] of cases) {
      const verdict = evaluateCandidateDriverState(site, observation)
      expect(verdict.action, reason).toBe("stop-report")
      expect(verdict.reasons.join(" "), reason).toContain(reason)
    }
  })
  test("T3 rate limit is its own named stop, never a retry", () => {
    const verdict = evaluateCandidateDriverState("t3-chat",
      { ...perfectT3, rateLimitState: "present" })
    expect(verdict.action).toBe("stop-report")
    expect(verdict.reasons.join(" ")).toContain("rate-limited")
    expect(verdict.reasons.join(" ")).toContain("never-retry")
    expect(verdict.canDispatch).toBe(false)
    expect(verdict.resendAllowed).toBe(false)
  })
})

describe("existing-browser unsupported sites are honest", () => {
  test("mappingRequired and connect labels name the missing wiring", async () => {
    for (const [siteId, plugin] of [["g4f", G4FPlugin],
      ["t3-chat", T3ChatPlugin]]) {
      const runtime = new ExistingBrowserRuntime(siteId, {},
        async () => { throw new Error("sender must not be called") })
      expect(runtime.supported, siteId).toBe(false)
      expect(runtime.mappingRequired(), siteId).toBe(true)
      await runtime.dispose()
      // Unwired sites open their tab for manual sign-in, then fail
      // closed: only open-site is sent, never discovery/dispatch.
      const commands = []
      const hooks = await plugin({}, { existingBrowser: true,
        existingBrowserSender: async (command) => {
          commands.push(command.type)
          if (command.type === "open-site")
            return { requestId: command.requestId, ok: true, siteId,
              state: "ready", created: true,
              session: "browser-managed", guidance: "none" }
          throw new Error("must not discover or dispatch")
        } })
      try {
        for (const method of hooks.auth.methods) {
          expect(method.label, siteId).not.toBe(
            "Connect website · existing browser tab")
          expect(method.label, siteId).toContain("chat map missing")
        }
        await expect(hooks.auth.methods[0].authorize())
          .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
        expect(commands, siteId).toEqual(["open-site"])
      } finally { await hooks.dispose() }
    }
  })
})

// --- G4F native-select discovery fixture -------------------------------
const nativeOption = (value, label, extra = {}) => ({
  value, label, textContent: label, disabled: false, hidden: false,
  selected: false, getAttribute: () => null, closest: () => null, ...extra
})
function nativeFixture({ modelOptions, providerOptions }) {
  // Persistent composer element: the identity stamp (H61-6) is
  // re-proved at the catalogue boundary on the same node.
  const composerNode = { isContentEditable: false, value: "", innerText: "" }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      getAttribute: async () => null,
      evaluate: async (fn, arg) => fn(composerNode, arg),
      locator: () => control({
        evaluateAll: async (fn, arg) => fn(modelOptions(), arg) }),
      ...extra
    }
    return locator
  }
  const select = control()
  const providerSelect = control({ locator: () => control({
    evaluateAll: async (fn, arg) => fn(providerOptions(), arg) }) })
  return {
    url: () => "https://g4f.dev/chat/", isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha")
        ? false : { width: 1, height: 1 },
    locator: (selector) => selector === "#model" ? select
      : selector === "#provider" ? providerSelect : control()
  }
}

describe("g4f discovery honesty: checked and provider scope", () => {
  test("checked-but-disabled model is not the catalogue checkedValue", async () => {
    const page = nativeFixture({
      modelOptions: () => [
        nativeOption("a", "Model A", { selected: true, disabled: true }),
        nativeOption("b", "Model B")],
      providerOptions: () => [nativeOption("p1", "P1", { selected: true })]
    })
    const models = await discoverUIModels(page, siteById("g4f"),
      selectorMap(siteById("g4f")))
    expect([...models.values()].map((row) => row.value)).toEqual(["b"])
    expect([...models.values()][0].selected).toBe(false)
    expect(models.catalogue.checkedValue).toBeNull()
  })
  test("provider/model flip after the stability proof fails incomplete", async () => {
    let provider = "p1", model = "a", providerReads = 0
    const page = nativeFixture({
      modelOptions: () => [nativeOption(model,
        `Model ${model.toUpperCase()}`, { selected: true })],
      providerOptions: () => {
        providerReads++
        const rows = [nativeOption("p1", "P1",
          { selected: provider === "p1" }),
          nativeOption("p2", "P2", { selected: provider === "p2" })]
        // Flip only after the two stability reads have both landed:
        // a catalogue built from the stale pair would scope model a
        // under provider p1 while the page now shows b under p2.
        if (providerReads >= 2) { provider = "p2"; model = "b" }
        return rows
      }
    })
    await expect(discoverUIModels(page, siteById("g4f"),
      selectorMap(siteById("g4f"))))
      .rejects.toThrow("BROWSER_CATALOGUE_INCOMPLETE")
  })
})

describe("monitor ground truth for g4f/t3 stops", () => {
  test("existing-browser unsupported is mapping-missing, not invalid-request", () => {
    expect(classifyBugError(
      new Error("EXISTING_BROWSER_SITE_UNSUPPORTED")).class)
      .toBe("discovery")
    expect(classifyBugCode("EXISTING_BROWSER_SITE_UNSUPPORTED").errorClass)
      .toBe("discovery")
    const event = sanitizeBugEvent({ site: "g4f", operation: "connect",
      stage: "connect-open", outcome: "blocked",
      error: new Error("EXISTING_BROWSER_SITE_UNSUPPORTED"),
      counts: { dispatchCount: 0 }, retry: { dispatched: false } })
    expect(event.detail).toMatchObject({ cause: "mapping-missing",
      nextAction: "update-site-mapping" })
    expect(event.retry).toMatchObject({ dispatched: false,
      automaticRetry: false })
  })
  test("g4f dialog gate is an owner-choice stop, not terms acceptance", () => {
    const event = sanitizeBugEvent({ site: "g4f", operation: "connect",
      stage: "connect-clearance", outcome: "blocked",
      error: new Error("BROWSER_CAPTCHA_REQUIRED"),
      counts: { dispatchCount: 0 }, retry: { dispatched: false },
      detail: { gate: "g4f-dialog", gateSignal: "consent-dialog",
        gateOutcome: "blocked" } })
    expect(event.detail).toMatchObject({ gate: "g4f-dialog",
      cause: "owner-choice-required",
      nextAction: "check-site-tab-manually" })
  })
  test("t3 429 and invisible hCaptcha keep exact cause/next/retry", () => {
    const limited = sanitizeBugEvent({ site: "t3-chat",
      operation: "connect", stage: "connect-navigation",
      outcome: "blocked", error: new Error("BROWSER_RATE_LIMITED"),
      counts: { dispatchCount: 0 }, retry: { dispatched: false } })
    expect(limited.detail).toMatchObject({ cause: "rate-limit",
      nextAction: "wait-then-retry-manually", httpStatus: 429 })
    expect(limited.retry.automaticRetry).toBe(false)
    const challenge = sanitizeBugEvent({ site: "t3-chat",
      operation: "chat", stage: "chat-dispatch", outcome: "blocked",
      error: Object.assign(new Error("BROWSER_CAPTCHA_REQUIRED"),
        { challengeKind: "invisible-token" }),
      counts: { dispatchCount: 1 }, retry: { dispatched: true } })
    // Proven dispatched (cycle 51 H50-1): do-not-resend outranks
    // the invisible-check guidance; cause/kind still name the gate.
    expect(challenge.detail).toMatchObject({
      cause: "human-verification",
      nextAction: "do-not-resend-check-site-tab",
      challengeKind: "invisible-token" })
    expect(challenge.retry).toMatchObject({ safety: "unsafe",
      dispatched: true, automaticRetry: false })
  })
})

describe("cycle 2: gate coherence, locator identity, readiness honesty", () => {
  test("challenge outcome must agree with its entry-gate state", () => {
    const g4f = g4fBundle({ challenge: { kind: "ai-dialog",
      state: "absent-proven", driverAction: "none",
      dispatchedTurnResent: false } })
    // gates say the dialog was human-cleared; challenge says it was
    // proven absent. Both cannot be the ground truth of one bundle.
    const g4fVerdict = evaluateCandidateMapping("g4f", g4f)
    expect(g4fVerdict.readyForReviewedMapChange).toBe(false)
    expect(g4fVerdict.rejected.join(" ")).toContain("gate-challenge-mismatch")
    const t3 = t3Bundle({ gates: { "invisible-hcaptcha": "absent-proven",
      "rate-limit": "absent-proven" } })
    const t3Verdict = evaluateCandidateMapping("t3-chat", t3)
    expect(t3Verdict.readyForReviewedMapChange).toBe(false)
    expect(t3Verdict.rejected.join(" ")).toContain("gate-challenge-mismatch")
    // Coherent absent-proven pair stays ready for review only.
    const coherent = t3Bundle({
      gates: { "invisible-hcaptcha": "absent-proven",
        "rate-limit": "absent-proven" },
      challenge: { kind: "invisible-hcaptcha", state: "absent-proven",
        driverAction: "none", dispatchedTurnResent: false } })
    expect(evaluateCandidateMapping("t3-chat", coherent)
      .readyForReviewedMapChange).toBe(true)
  })
  test("locator duplicate identity ignores whitespace spelling", () => {
    const bundle = t3Bundle()
    bundle.locators = bundle.locators.map((entry) =>
      entry.slot === "newChat"
        ? { ...entry, role: "button", label: "Send  message",
            scope: "composer  form" }
        : entry)
    const verdict = evaluateCandidateMapping("t3-chat", bundle)
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.rejected.join(" "))
      .toContain("duplicate role/label identity")
  })
  test("target-id alias across slots is a duplicate control", () => {
    const bundle = g4fBundle()
    bundle.selectors = { ...bundle.selectors, send: "textarea#userInput" }
    const verdict = evaluateCandidateMapping("g4f", bundle)
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.rejected.join(" ")).toContain("selector-duplicate")
    // A shared ancestor scope is not a duplicate: both controls
    // live under #chat but are distinct elements.
    const scoped = t3Bundle()
    scoped.selectors = { ...scoped.selectors,
      composer: "#chat textarea", send: "#chat button" }
    expect(evaluateCandidateMapping("t3-chat", scoped).rejected.join(" "))
      .not.toContain("selector-duplicate")
  })
  test("readiness names existing-browser unsupported exactly", async () => {
    const { modelReadiness } = await import("../../src/doctor.mjs")
    for (const site of ["g4f", "t3-chat"]) {
      const readiness = modelReadiness({ site, mapping: {
        chatReady: false, pickerReady: false,
        missing: ["EXISTING_BROWSER_SITE_UNSUPPORTED"],
        error: "EXISTING_BROWSER_SITE_UNSUPPORTED",
        existingBrowser: true } })
      expect(readiness.map.state, site).toBe("missing")
      expect(readiness.toolCall.advertised, site).toBe(false)
      expect(readiness.toolCall.reason, site).toBe("map-missing")
      expect(readiness.nextAction.summary, site)
        .toContain(`${site}-unsupported-discovery`)
      expect(readiness.nextAction.summary, site)
        .toContain("switching browser mode alone will not enable")
      expect(readiness.nextAction.summary, site)
        .not.toContain("existingBrowser to false")
      expect(readiness.nextAction.summary, site)
        .not.toContain("Fix the invalid")
    }
  })
  test("doctor warning text for existing-unsupported is exact", async () => {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { runDoctor } = await import("../../src/doctor.mjs")
    const old = process.env.MAXROUTER_CONFIG_DIR
    const dir = await mkdtemp(join(tmpdir(), "scan-g4f-t3-doctor-"))
    process.env.MAXROUTER_CONFIG_DIR = dir
    try {
      await writeFile(join(dir, "browser.json"), JSON.stringify({
        sites: { g4f: { existingBrowser: true },
          "t3-chat": { existingBrowser: true } } }))
      const report = await runDoctor()
      for (const site of ["g4f", "t3-chat"]) {
        const check = report.checks.find((entry) => entry.id === site)
        // By-design fail-closed is a warning, not a broken install:
        // doctor must be able to go green on a correct setup.
        expect(check.ok, site).toBe(true)
        expect(check.warning, site).toBe(true)
        expect(check.detail, site)
          .toContain("EXISTING_BROWSER_SITE_UNSUPPORTED")
        expect(check.detail, site).toContain("unsupported by design")
        expect(check.detail, site)
          .toContain(`${site}-unsupported-discovery`)
        expect(check.detail, site)
          .not.toContain("existingBrowser to false")
        expect(check.detail, site)
          .not.toContain("custom selectors are invalid")
        const row = report.sites.find((entry) => entry.id === site)
        expect(row.mappingReady, site).toBe(false)
        expect(row.liveChatVerified, site).toBe(false)
        expect(row.readiness.map.state, site).toBe("missing")
      }
    } finally {
      if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR
      else process.env.MAXROUTER_CONFIG_DIR = old
      await rm(dir, { recursive: true, force: true })
    }
  })
})
