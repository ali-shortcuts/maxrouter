import { test, expect, beforeAll, afterAll } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  classifyBugCode, classifyBugError, sanitizedBugRecord, sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"
import {
  manualGoogleStatus, manualGoogleEvidence, missingChatControls,
  siteById, selectorMap, mappingReport
} from "../../src/browser/sites.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { siteGuidance } from "../../src/browser/provider.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { classifyChallengeKind } from "../../src/browser/ui.mjs"

// Lane other-sites2: G4F / AskAI / T3 / Infinall must get their own
// bug records and guidance (never Arena's), honest Google evidence
// scope, closed-enum bug detail, no selectable models on any host
// while the chat map is missing, invisible-hCaptcha guidance for T3,
// and cookie-429 wait/no-rotation. No sign-in, bypass, trial or spam:
// every check here is offline with doubles only.


// Isolated-profile behaviour is the subject here; existing-browser
// is the default Connect path, so fixture sites opt in explicitly.
let configRoot, previousConfigDir
beforeAll(async () => {
  previousConfigDir = process.env.MAXROUTER_CONFIG_DIR
  configRoot = await mkdtemp(join(tmpdir(), "maxrouter-other-sites2-"))
  await writeFile(join(configRoot, "browser.json"), JSON.stringify({ sites:
    Object.fromEntries(["g4f", "askai", "t3-chat", "infinall"]
      .map((id) => [id, { existingBrowser: false }])) }))
  process.env.MAXROUTER_CONFIG_DIR = configRoot
})
afterAll(async () => {
  if (previousConfigDir === undefined) delete process.env.MAXROUTER_CONFIG_DIR
  else process.env.MAXROUTER_CONFIG_DIR = previousConfigDir
  await rm(configRoot, { recursive: true, force: true })
})

test("recordBug records each unmapped site under its own id, not Arena", async () => {
  for (const site of ["g4f", "askai", "t3-chat", "infinall"]) {
    const runtime = new BrowserRuntime(site)
    const events = []
    runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
    try {
      await runtime.recordBug({ step: "connect-confirm", authPath: "browser",
        outcome: "observed", code: "BROWSER_MAPPING_REQUIRED",
        windowState: "open-preserved", profileState: "preserved", dispatchCount: 0,
        observed: { composer: true, send: false, newChat: false, picker: true },
        counts: { composer: 1, modelSelect: 1, modelTrigger: 0 } })
    } finally { await runtime.dispose().catch(() => {}) }
    expect(events).toHaveLength(1)
    expect(events[0].site).toBe(site)
    expect(events[0].operation).not.toBe("arena-section")
    expect(events[0].page.counts.modelSelect).toBe(1)
    // Missing controls are a closed enum, derived from the site map.
    expect(events[0].detail.missingControls).toEqual(
      missingChatControls(selectorMap(siteById(site))))
    expect(events[0].detail.missingControls.length).toBeGreaterThan(0)
  }
})

test("bug classification covers Google and cookie codes precisely", () => {
  expect(classifyBugError(new Error("BROWSER_GOOGLE_NOT_AVAILABLE")))
    .toMatchObject({ class: "google-not-available", retrySafety: "manual" })
  for (const code of ["COOKIE_IMPORT_INVALID", "COOKIE_IMPORT_WRONG_SITE",
    "COOKIE_IMPORT_EXPIRED", "COOKIE_IMPORT_RESTART_REQUIRED",
    "COOKIE_IMPORT_GOOGLE_NOT_ALLOWED", "COOKIE_IMPORT_NAME_REQUIRED"]) {
    expect(classifyBugError(new Error(code)))
      .toMatchObject({ class: "cookie-import", retrySafety: "manual" })
    // A Google cookie refusal is a cookie-import refusal, never a
    // Google-availability claim.
    expect(classifyBugCode(code).errorClass).toBe("cookie-import")
  }
  expect(classifyBugCode("BROWSER_GOOGLE_NOT_AVAILABLE").errorClass)
    .toBe("google-not-available")
})

test("bug detail enums: missingControls and challengeKind are closed", () => {
  const event = sanitizedBugRecord("t3-chat", {
    step: "connect-confirm", outcome: "blocked",
    code: "BROWSER_CAPTCHA_REQUIRED", challengeKind: "invisible-token",
    missingControls: ["assistant", "assistant", "secret-token", "composer", 42],
    counts: { modelSelect: 2, composer: 1 }
  })
  expect(event.site).toBe("t3-chat")
  expect(event.detail.challengeKind).toBe("invisible-token")
  expect(event.detail.missingControls).toEqual(["assistant", "composer"])
  expect(event.page.counts.modelSelect).toBe(2)
  const forged = sanitizedBugRecord("g4f", {
    step: "connect-confirm", outcome: "blocked",
    code: "BROWSER_CAPTCHA_REQUIRED", challengeKind: "solve-it-for-me",
    missingControls: "assistant"
  })
  expect(forged.detail.challengeKind).toBeUndefined()
  expect(forged.detail.missingControls).toBeUndefined()
})

test("Google evidence scope: T3 not-observed, Infinall/G4F scoped", () => {
  // T3: zero Google controls on the guest landing and after send is
  // not proof about the unobserved sign-in surface.
  expect(manualGoogleStatus("t3-chat")).toBe("not-observed")
  const t3 = manualGoogleEvidence("t3-chat")
  expect(t3.status).toBe("not-observed")
  expect(t3.scope).toContain("guest")
  expect(t3.unobserved.join(" ")).toContain("sign-in")
  const infinall = manualGoogleEvidence("infinall")
  expect(infinall.status).toBe("not-observed")
  expect(infinall.scope).toContain("GSI")
  expect(infinall.unobserved.join(" ")).toContain("visibly rendered")
  const g4f = manualGoogleEvidence("g4f")
  expect(g4f.status).toBe("not-offered")
  expect(g4f.scope).toContain("guest")
  expect(g4f.unobserved.join(" ")).toContain("signed-in")
  // The mapping report carries the same scoped evidence.
  const report = mappingReport(siteById("t3-chat"), selectorMap(siteById("t3-chat")))
  expect(report.manualGoogleStatus).toBe("not-observed")
  expect(report.manualGoogleEvidence.scope).toBe(t3.scope)
})

test("site guidance names the site and legitimate alternatives, never Arena", () => {
  for (const [site, label] of [["g4f", "G4F Chat"], ["askai", "AskAI.free"],
    ["t3-chat", "T3 Chat"], ["infinall", "Infinall"]]) {
    for (const code of ["BROWSER_MAPPING_REQUIRED", "BROWSER_ACCESS_DENIED"]) {
      const text = siteGuidance(code, site)
      expect(text).toContain(label)
      expect(text).not.toContain("for Arena")
      expect(text).toContain("maxrouter-bugs.jsonl")
    }
  }
  // Alternatives stay legitimate and site-honest: no Google route is
  // invented for G4F, AskAI's offered Google link is manual-only, T3
  // and Infinall Google is checked visibly, never assumed.
  expect(siteGuidance("BROWSER_MAPPING_REQUIRED", "g4f")).not.toContain("Continue with Google")
  expect(siteGuidance("BROWSER_MAPPING_REQUIRED", "askai")).toContain("Continue with Google")
  expect(siteGuidance("BROWSER_MAPPING_REQUIRED", "t3-chat")).toContain("not observed")
  expect(siteGuidance("BROWSER_MAPPING_REQUIRED", "infinall")).toContain("visibly")
  for (const site of ["g4f", "askai", "t3-chat", "infinall"])
    expect(siteGuidance("BROWSER_MAPPING_REQUIRED", site)).toContain("cookie")
})

test("no selectable models on harness/provider hosts while map missing", async () => {
  for (const site of ["g4f", "askai", "t3-chat", "infinall"]) {
    let created = 0
    const harness = new BrowserHarness({
      connections: { [site]: newProfileId() },
      runtimeFactory: () => {
        created++
        return { models: async () => new Map([["ui2-x", { id: "ui2-x", name: "Forged" }]]),
          dispose: async () => {} }
      }
    })
    try {
      await expect(harness.models({ site })).rejects.toThrow("BROWSER_MAPPING_REQUIRED")
      expect(created).toBe(0)
      expect(harness.lastDiscoveryError(site)?.code).toBe("BROWSER_MAPPING_REQUIRED")
    } finally { await harness.dispose().catch(() => {}) }
  }
})

test("T3 invisible hCaptcha is an enum kind with no-widget guidance", () => {
  expect(classifyChallengeKind({ siteId: "t3-chat",
    alertText: "HcaptchaRenderTimeoutError at getHcaptchaToken" }))
    .toBe("invisible-token")
  expect(classifyChallengeKind({ siteId: "t3-chat", visibleChallenge: true }))
    .toBe("visible-interactive")
  expect(classifyChallengeKind({ siteId: "duckai",
    alertText: "HcaptchaRenderTimeoutError" })).toBe("unknown")
  const text = siteGuidance("BROWSER_CAPTCHA_REQUIRED", "t3-chat",
    { challengeKind: "invisible-token" })
  expect(text).toContain("invisible hCaptcha")
  expect(text).toContain("no checkbox")
  expect(text).not.toContain("Solve the CAPTCHA")
})

test("cookie 429 guidance waits and forbids session rotation", () => {
  const text = siteGuidance("BROWSER_RATE_LIMITED", "t3-chat")
  expect(text).toContain("429")
  expect(text).toContain("Wait")
  expect(text).toContain("do not rotate")
  expect(text).toContain("re-paste")
})

test("confirmation access stop names the site, not Arena; 429 waits", async () => {
  const helper = await confirmationPage({
    label: "T3 Chat", mappingRequired: true, mappingObservation: "browser",
    validate: async () => ({ observed: null, accessCode: "BROWSER_RATE_LIMITED", challenge: false })
  })
  try {
    const res = await fetch(helper.url, { method: "POST",
      headers: { origin: new URL(helper.url).origin } })
    const body = await res.text()
    expect(body).toContain("T3 Chat")
    expect(body).not.toContain("for Arena")
    expect(body).toContain("429")
    expect(body).toContain("do not rotate")
  } finally { helper.cancel(); await helper.completion.catch(() => {}) }
})

test("cloud mapping evidence is fail-closed and transfers nothing", async () => {
  const { CLOUD_MAPPING_EVIDENCE } = await import("../../src/browser/sites.mjs")
  for (const site of ["g4f", "askai", "t3-chat", "infinall"]) {
    const evidence = CLOUD_MAPPING_EVIDENCE[site]
    expect(evidence.source).toBe("cloud-mapping-only")
    expect(evidence.transfersSession).toBe(false)
    expect(evidence.enablesChat).toBe(false)
    const report = mappingReport(siteById(site), selectorMap(siteById(site)))
    expect(report.chatReady).toBe(false)
    expect(report.cloudEvidence).toBe(evidence)
  }
  expect(CLOUD_MAPPING_EVIDENCE["t3-chat"].observations.join(" "))
    .toContain("GPT-6 Luna")
  expect(CLOUD_MAPPING_EVIDENCE["t3-chat"].observations.join(" "))
    .toContain("Favorites")
  // Cloud signed-in evidence does not move isolated-profile status.
  expect(manualGoogleStatus("t3-chat")).toBe("not-observed")
  expect(manualGoogleStatus("infinall")).toBe("not-observed")
  expect(CLOUD_MAPPING_EVIDENCE["t3-chat"].observations.join(" "))
    .toContain("Failed toast")
  expect(CLOUD_MAPPING_EVIDENCE["t3-chat"].gates.join(" "))
    .toContain("never auto-resent")
  expect(CLOUD_MAPPING_EVIDENCE.g4f.observations.join(" ")).toContain("122")
  expect(CLOUD_MAPPING_EVIDENCE.askai.gates.join(" ")).toContain("trial")
  expect(CLOUD_MAPPING_EVIDENCE.askai.ownerDecision).toContain("queued")
  expect(CLOUD_MAPPING_EVIDENCE.infinall.ownerDecision).toContain("queued")
  expect(CLOUD_MAPPING_EVIDENCE.infinall.gates.join(" ")).toContain("Terms")
})
