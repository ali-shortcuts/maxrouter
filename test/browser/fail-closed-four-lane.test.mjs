import { describe, test, expect } from "bun:test"
import { readFile } from "node:fs/promises"
import {
  FAIL_CLOSED_SITE_IDS, FAIL_CLOSED_INNER_STAGES,
  failClosedSiteDetail, failClosedSiteError, siteById
} from "../../src/browser/sites.mjs"
import {
  ExistingBrowserRuntime, validateExistingBrowserCommand,
  EXISTING_BROWSER_PROFILE_ID
} from "../../src/browser/existing-browser.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { defineBrowserProvider, safeFailure }
  from "../../src/browser/provider.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import {
  sanitizeBugEvent, sanitizedBugRecord, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { formatCliError } from "../../src/browser/cli-errors.mjs"
import { modelGateError, failureDescriptor }
  from "../../integrations/deepseek-harness/bridge.ts"

// Lane 5: G4F / AskAI.free / T3 Chat / Infinall fail-closed honesty.
// Offline fixtures only: no live site, no invented selector, zero
// dispatch. Connect opens the tab and runs the manual sign-in watch;
// discovery/chat then refuse unsupported-by-design with the exact
// code, per-site inner stage and enabling next step, zero models,
// and no generic login/layout/quota masking.

const SITES = [
  { id: "g4f", label: "G4F Chat",
    why: "zero enabled model values",
    evidence: "exactly one assistant message" },
  { id: "askai", label: "AskAI.free",
    why: "only the guest landing page is reviewed",
    evidence: "manual sign-in observation of the signed-in chat surface" },
  { id: "t3-chat", label: "T3 Chat",
    why: "no completed reply has ever been observed",
    evidence: "a completed reply in a manually cleared session" },
  { id: "infinall", label: "Infinall",
    why: "only the email sign-in gate is reviewed",
    evidence: "manual sign-in observation of the signed-in chat surface" }
]
const capture = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected rejection")
}
const expectDescriptor = (error, site, operation, surface) => {
  const detail = failClosedSiteDetail(site.id, operation, surface)
  expect(error.code, site.id).toBe(detail.code)
  expect(error.innerStage, site.id)
    .toBe(`${site.id}-unsupported-${operation}`)
  expect(error.unsupportedByDesign, site.id).toBe(true)
  expect(error.dispatchAttempted, site.id).toBe(false)
  expect(error.notDispatched, site.id).toBe(true)
  expect(error.message, site.id).toContain(detail.code)
  expect(error.message, site.id).toContain(site.label)
  expect(error.message, site.id).toContain("unsupported by design")
  expect(error.message, site.id).toContain(site.why)
  expect(error.message, site.id).toContain("Zero models are listed")
  expect(error.message, site.id).toContain("nothing was dispatched")
  expect(error.message, site.id)
    .toContain("switching browser mode alone will not enable it")
  expect(error.message, site.id).toContain("Next step:")
  expect(error.message, site.id).toContain(site.evidence)
  expect(error.nextStep, site.id).toContain(site.evidence)
  return detail
}

describe("shared fail-closed descriptor", () => {
  test("every site/operation/surface names site, why and enabling evidence", () => {
    expect([...FAIL_CLOSED_SITE_IDS])
      .toEqual(["g4f", "askai", "t3-chat", "infinall"])
    expect(FAIL_CLOSED_INNER_STAGES).toHaveLength(12)
    for (const site of SITES) {
      expect(siteById(site.id).label).toBe(site.label)
      for (const operation of ["connect", "discovery", "chat"]) {
        for (const surface of ["existing-browser", "isolated"]) {
          const detail = failClosedSiteDetail(site.id, operation, surface)
          expect(detail.code, `${site.id}/${operation}/${surface}`).toBe(
            surface === "isolated" ? "BROWSER_MAPPING_REQUIRED"
              : "EXISTING_BROWSER_SITE_UNSUPPORTED")
          expect(detail.innerStage)
            .toBe(`${site.id}-unsupported-${operation}`)
          expect(detail.models).toBe(0)
          expect(detail.dispatchAttempted).toBe(false)
          expect(detail.message).toContain(site.why)
          expect(detail.nextStep).toContain(site.evidence)
          expectDescriptor(
            failClosedSiteError(site.id, operation, surface),
            site, operation, surface)
        }
      }
    }
    // Wired sites have no fail-closed descriptor.
    for (const id of ["duckai", "gemma", "arena", "deepseek"])
      expect(failClosedSiteDetail(id, "chat")).toBeNull()
  })

  test("all 12 inner stages exist in every mirrored enum", async () => {
    const files = [
      "../../src/browser/bug-monitor.mjs",
      "../../src/browser/existing-browser.mjs",
      "../../src/browser/extension-popup.mjs",
      "../../extension/background.js",
      "../../extension/content.js",
      "../../extension/popup.js"
    ]
    for (const file of files) {
      const text = await readFile(new URL(file, import.meta.url), "utf8")
      for (const stage of FAIL_CLOSED_INNER_STAGES)
        expect(text, `${file} ${stage}`).toContain(`"${stage}"`)
    }
  })

  test("extension refuses discovery/chat before any DOM/layout read", async () => {
    const background = await readFile(
      new URL("../../extension/background.js", import.meta.url), "utf8")
    const content = await readFile(
      new URL("../../extension/content.js", import.meta.url), "utf8")
    const popup = await readFile(
      new URL("../../extension/popup.js", import.meta.url), "utf8")
    expect(background).toContain("UNSUPPORTED_SITES")
    expect(background).toContain("EXISTING_BROWSER_SITE_UNSUPPORTED")
    expect(background).toContain("unsupportedStage")
    expect(content).toContain("UNSUPPORTED")
    expect(content).toContain("EXISTING_BROWSER_SITE_UNSUPPORTED")
    // Unknown sites stay request-invalid, never mapping-masked.
    expect(content).not.toContain('fail("BROWSER_MAPPING_REQUIRED")')
    expect(popup).toContain("unsupported by design: tab/sign-in watch only")
  })
})

describe("existing-browser connect: tab + login watch, then honest refusal", () => {
  // Guidance must name the exact next step for its state (cycle 30
  // coherent bridge validator, 63da4a42): a login/challenge/terms/
  // rate-limited tab never rides with guidance "none".
  const guidanceFor = (state) => ({
    ready: "none", challenge: "manual-verification",
    "login-required": "manual-sign-in",
    "terms-required": "manual-terms",
    "rate-limited": "quota-reset" })[state] ?? "none"
  const senderFor = (site, states, commands) => async (command) => {
    commands.push(command.type)
    if (command.type === "open-site")
      return { requestId: command.requestId, ok: true, siteId: site.id,
        state: states[0], created: true,
        session: "browser-managed", guidance: guidanceFor(states[0]) }
    if (command.type === "site-state") {
      const state = states.length > 1 ? states.shift() : states[0]
      return { requestId: command.requestId, ok: true, siteId: site.id,
        state, session: "browser-managed",
        guidance: guidanceFor(state) }
    }
    throw new Error(`must not send ${command.type}`)
  }

  for (const site of SITES) {
    test(`${site.id} ready tab: only open-site, connect descriptor`, async () => {
      const commands = []
      const runtime = new ExistingBrowserRuntime(site.id, {},
        senderFor(site, ["ready"], commands))
      try {
        const error = await capture(runtime.authorize("browser"))
        expectDescriptor(error, site, "connect", "existing-browser")
        expect(error.message).toContain("reported ready")
        expect(commands).toEqual(["open-site"])
      } finally { await runtime.dispose() }
    })

    test(`${site.id} login then ready: watch runs, still unsupported`, async () => {
      const commands = []
      // Generous watch budget: the assertion is that the watch
      // clears and still refuses, not that two polls land inside
      // one loaded second (flake under parallel lanes).
      const runtime = new ExistingBrowserRuntime(site.id,
        { captchaWaitMs: 15_000 },
        senderFor(site, ["login-required", "login-required", "ready"],
          commands))
      try {
        const error = await capture(runtime.authorize("browser"))
        expectDescriptor(error, site, "connect", "existing-browser")
        expect(error.message).toContain("watch cleared")
        expect(error.message).not.toContain("resumes discovery")
        expect(commands[0]).toBe("open-site")
        expect(commands).toContain("site-state")
        expect(commands).not.toContain("discover-models")
        expect(commands).not.toContain("chat-turn")
      } finally { await runtime.dispose() }
    })
  }

  // A gate that never clears must not mask the predetermined verdict
  // as generic login/captcha/terms/quota, and must not promise that
  // discovery resumes after clearing it.
  const gates = [
    ["g4f", "login-required", "BROWSER_LOGIN_REQUIRED"],
    ["askai", "challenge", "BROWSER_CAPTCHA_REQUIRED"],
    ["t3-chat", "terms-required", "BROWSER_TERMS_REQUIRED"],
    ["infinall", "rate-limited", "BROWSER_RATE_LIMITED"]
  ]
  for (const [siteId, state, gateCode] of gates) {
    const site = SITES.find((entry) => entry.id === siteId)
    test(`${siteId} ${state} never clears: connect descriptor, gate named`, async () => {
      const commands = []
      const runtime = new ExistingBrowserRuntime(siteId,
        { captchaWaitMs: 1000 },
        senderFor(site, [state], commands))
      try {
        const error = await capture(runtime.authorize("browser"))
        expectDescriptor(error, site, "connect", "existing-browser")
        expect(error.code).not.toBe(gateCode)
        expect(error.observedGateCode).toBe(gateCode)
        expect(error.message).toContain(gateCode)
        expect(error.message)
          .toContain("clearing it would not enable discovery or chat")
        expect(error.message).not.toContain("resumes discovery")
        expect(commands).not.toContain("discover-models")
        expect(commands).not.toContain("chat-turn")
      } finally { await runtime.dispose() }
    })
  }

  for (const site of SITES) {
    test(`${site.id} direct discovery/chat refuse before any send`, async () => {
      let sent = 0
      const runtime = new ExistingBrowserRuntime(site.id, {},
        async () => { sent++; throw new Error("must not send") })
      try {
        expectDescriptor(
          await capture(runtime.models(EXISTING_BROWSER_PROFILE_ID)),
          site, "discovery", "existing-browser")
        expectDescriptor(
          await capture(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID, {
            model: "anything",
            messages: [{ role: "user", content: "must not send" }]
          })), site, "chat", "existing-browser")
        expect(sent).toBe(0)
        const requestId = "123e4567-e89b-42d3-a456-426614174000"
        let error
        try {
          validateExistingBrowserCommand({ type: "discover-models",
            requestId, siteId: site.id })
        } catch (caught) { error = caught }
        expectDescriptor(error, site, "discovery", "existing-browser")
        error = undefined
        try {
          validateExistingBrowserCommand({ type: "chat-turn",
            requestId, siteId: site.id, model: "x", prompt: "hi" })
        } catch (caught) { error = caught }
        expectDescriptor(error, site, "chat", "existing-browser")
      } finally { await runtime.dispose() }
    })
  }
})

describe("provider face: zero models, exact chat refusal", () => {
  for (const site of SITES) {
    for (const existingBrowser of [true, false]) {
      const surface = existingBrowser ? "existing-browser" : "isolated"
      test(`${site.id} ${surface} models/chat/refresh fail closed`, async () => {
        const commands = []
        const hooks = await defineBrowserProvider(site.id)({}, {
          existingBrowser,
          existingBrowserSender: async (command) => {
            commands.push(command.type)
            throw new Error("must not send")
          }
        })
        try {
          expectDescriptor(
            await capture(hooks.provider.models({}, { auth: null })),
            site, "discovery", surface)
          const refresh = await hooks.auth.action(
            "refresh-models", async () => null)
          expect(refresh.ok).toBe(false)
          expect(refresh.models).toEqual({})
          expect(refresh.innerStage)
            .toBe(`${site.id}-unsupported-discovery`)
          expect(refresh.nextStep).toContain(site.evidence)
          expect(refresh.detail).toContain(site.why)
          expect(refresh.lastDiscoveryError.innerStage)
            .toBe(`${site.id}-unsupported-discovery`)
          const loader = await hooks.auth.loader(async () => null)
          const response = await loader.fetch(
            "https://multiverse-browser.invalid/v1/chat/completions", {
              method: "POST",
              body: JSON.stringify({ model: "anything",
                messages: [{ role: "user", content: "must not send" }] })
            })
          const payload = await response.json()
          expect(payload.error.code).toBe(existingBrowser
            ? "EXISTING_BROWSER_SITE_UNSUPPORTED"
            : "BROWSER_MAPPING_REQUIRED")
          expect(payload.error.inner_stage)
            .toBe(`${site.id}-unsupported-chat`)
          expect(payload.error.unsupported_by_design).toBe(true)
          expect(payload.error.dispatch_attempted).toBe(false)
          expect(payload.error.next_step).toContain(site.evidence)
          expect(payload.error.message).toContain(site.label)
          expect(payload.error.message).toContain(site.why)
          expect(payload.error.message)
            .not.toContain("Check the browser window and selector mapping")
          expect(commands).toEqual([])
        } finally { await hooks.dispose() }
      })
    }
  }

  test("safeFailure never masks unsupported/mapping as captcha/cancelled", () => {
    for (const site of SITES) {
      for (const surface of ["existing-browser", "isolated"]) {
        const error = failClosedSiteError(site.id, "chat", surface)
        error.challengeWaiting = true
        error.hostAborted = true
        expect(safeFailure(error)).toBe(error.code)
      }
    }
  })
})

describe("isolated runtime: descriptor before login/layout/shape", () => {
  for (const site of SITES) {
    test(`${site.id} models/chat refuse untouched, malformed chat included`, async () => {
      const runtime = new BrowserRuntime(site.id)
      let opened = 0
      runtime.context = async () => {
        opened++
        throw new Error("must not open a browser")
      }
      try {
        expectDescriptor(
          await capture(runtime.models(
            "11111111-1111-4111-8111-111111111111")),
          site, "discovery", "isolated")
        expect(runtime.lastDiscoveryError()?.innerStage)
          .toBe(`${site.id}-unsupported-discovery`)
        expectDescriptor(
          await capture(runtime.chatTurn(
            "11111111-1111-4111-8111-111111111111",
            { model: 123, messages: "malformed" })),
          site, "chat", "isolated")
        expect(opened).toBe(0)
      } finally { await runtime.dispose() }
    })
  }
})

describe("harness face: gate before runtime creation", () => {
  for (const site of SITES) {
    test(`${site.id} models/chat/status/model-test + mapping detail`, async () => {
      let created = 0
      const harness = new BrowserHarness({
        connections: {},
        runtimeFactory: () => { created++; throw new Error("must not create") }
      })
      try {
        const mapping = harness.siteMapping(siteById(site.id))
        expect(mapping.mappingReady).toBe(false)
        expect(mapping.mapping.unsupportedByDesign).toBe(true)
        expect(mapping.mapping.innerStage)
          .toBe(`${site.id}-unsupported-discovery`)
        expect(mapping.mapping.why).toContain(site.why)
        expect(mapping.mapping.nextStep).toContain(site.evidence)
        expectDescriptor(
          await capture(harness.models({ site: site.id })),
          site, "discovery", "existing-browser")
        expect(harness.lastDiscoveryError(site.id)?.innerStage)
          .toBe(`${site.id}-unsupported-discovery`)
        expectDescriptor(
          await capture(harness.chat({ site: site.id,
            conversationId: "lane5-fixture", model: "anything",
            messages: [{ role: "user", content: "must not send" }] })),
          site, "chat", "existing-browser")
        expectDescriptor(
          await capture(harness.status({ site: site.id })),
          site, "discovery", "existing-browser")
        if (site.id === "g4f") {
          // A malformed claim identity must not mask the verdict.
          expectDescriptor(
            await capture(harness.modelTest({ site: site.id,
              model: "anything", auth: "guest", upTo: 0 })),
            site, "discovery", "existing-browser")
        }
        const tested = await harness.modelTest({ site: site.id,
          model: "anything", auth: "guest", upTo: 0,
          ...(site.id === "g4f" ? { provider: "fixture" } : {}) })
        expect(tested.status).toBe("blocked")
        expect(tested.code).toBe("EXISTING_BROWSER_SITE_UNSUPPORTED")
        expect(tested.dispatched).toBe(false)
        expect(tested.innerStage)
          .toBe(`${site.id}-unsupported-discovery`)
        expect(tested.nextStep).toContain(site.evidence)
        expect(tested.detail).toContain(site.why)
        expect(created).toBe(0)
      } finally { await harness.close?.() }
    })
  }
})

describe("bug monitor + DSH verdicts", () => {
  for (const site of SITES) {
    test(`${site.id} monitor keeps stage, honest cause/next/verdict`, () => {
      for (const surface of ["existing-browser", "isolated"]) {
        const error = failClosedSiteError(site.id, "chat", surface)
        const event = sanitizeBugEvent({ site: site.id,
          operation: "chat", stage: "chat-routing", outcome: "blocked",
          error, detail: { innerStage: error.innerStage },
          counts: { dispatchCount: 0 }, retry: { dispatched: false } })
        expect(event.detail.cause, surface).toBe("mapping-missing")
        expect(event.detail.nextAction, surface)
          .toBe("update-site-mapping")
        expect(event.detail.innerStage, surface)
          .toBe(`${site.id}-unsupported-chat`)
        const record = sanitizedBugRecord(site.id,
          { step: "chat-routing", outcome: "blocked", code: error.code,
            innerStage: error.innerStage, dispatchCount: 0 })
        expect(record.detail.cause, surface).toBe("mapping-missing")
        expect(record.detail.nextAction, surface)
          .toBe("update-site-mapping")
        expect(record.detail.innerStage, surface)
          .toBe(`${site.id}-unsupported-chat`)
        expect(siteVerdictOf([event], site.id).state, surface)
          .toBe("unsupported-by-design")
      }
    })
  }

  test("CLI formatting keeps the descriptor, never a generic line", () => {
    for (const site of SITES) {
      for (const surface of ["existing-browser", "isolated"]) {
        const text = formatCliError(
          failClosedSiteError(site.id, "connect", surface),
          { fallbackCode: "BROWSER_OPERATION_FAILED",
            generic: "generic fallback" })
        expect(text, `${site.id}/${surface}`).toContain(site.label)
        expect(text).toContain(site.why)
        expect(text).toContain(`${site.id}-unsupported-connect`)
        expect(text).toContain(site.evidence)
        expect(text).not.toContain("generic fallback")
      }
    }
  })

  test("DSH gate names existing-unsupported, guidance never promises isolated", () => {
    for (const site of SITES) {
      expect(modelGateError({ mappingReady: false,
        connectionConfigured: true, siteId: site.id,
        existingBrowser: true }))
        .toBe("EXISTING_BROWSER_SITE_UNSUPPORTED")
      const descriptor = failureDescriptor(
        failClosedSiteError(site.id, "chat", "existing-browser"))
      expect(descriptor.code)
        .toBe("MAXROUTER_EXISTING_BROWSER_SITE_UNSUPPORTED")
      expect(descriptor.message)
        .toContain(`Inner stage: ${site.id}-unsupported-chat`)
      expect(descriptor.message).toContain("zero models")
      expect(descriptor.message)
        .toContain("switching to the isolated browser alone will not enable")
      expect(descriptor.message)
        .not.toContain("remove existingBrowser for it to use the isolated")
    }
  })
})
