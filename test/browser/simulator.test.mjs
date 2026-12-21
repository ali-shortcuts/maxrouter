import { test, expect } from "bun:test"
import {
  SIMULATOR_SCENARIOS, validateScenario, seededOrder, createEpisode,
  redactAriaSnapshot, buildSimulatorReport, classifyEvidence,
  assertSimulatorCannotClaimLive, simulatorHtml, SIMULATOR_SELECTORS
} from "../simulator/simulator.mjs"

// OSS-harness lane: deterministic synthetic simulator. Every result here
// is simulator evidence only; it must never upgrade a live claim.

test("registry covers the fault matrix with bounded dispatch expectations", () => {
  const faults = new Set(SIMULATOR_SCENARIOS.map((s) => s.fault))
  for (const fault of ["none", "http-403", "http-429", "challenge", "login-gate",
    "stall", "ambiguous-answer", "duplicate-composer", "error-after-dispatch",
    "model-drift", "slow-stream"])
    expect(faults.has(fault)).toBe(true)
  for (const scenario of SIMULATOR_SCENARIOS) {
    expect(validateScenario(scenario)).toEqual([])
    expect([0, 1]).toContain(scenario.expectedDispatches)
    expect(["pass", "fail-closed", "inconclusive"]).toContain(scenario.expectedOutcome)
  }
  expect(new Set(SIMULATOR_SCENARIOS.map((s) => s.id)).size).toBe(SIMULATOR_SCENARIOS.length)
})

test("forbidden bypass/stealth/credential features are rejected, never simulated as a route", () => {
  for (const bad of [
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, stealth: true },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, note: "solve captcha" },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, cookieForward: "a=b" },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, storageState: "auth.json" },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, har: "real.har" },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 1, proxy: "residential" },
    { id: "x", fault: "none", expectedOutcome: "pass", expectedDispatches: 2 },
    { id: "x", fault: "invented", expectedOutcome: "pass", expectedDispatches: 1 }
  ]) expect(validateScenario(bad).length).toBeGreaterThan(0)
})

test("seeded order is deterministic and seed-sensitive (BrowserGym-style reset)", () => {
  const a = seededOrder(SIMULATOR_SCENARIOS, 42).map((s) => s.id)
  const b = seededOrder(SIMULATOR_SCENARIOS, 42).map((s) => s.id)
  const c = seededOrder(SIMULATOR_SCENARIOS, 7).map((s) => s.id)
  expect(a).toEqual(b)
  expect(a).not.toEqual(c)
  expect([...a].sort()).toEqual(SIMULATOR_SCENARIOS.map((s) => s.id).sort())
})

test("episode step budget and action allowlist fail closed; history is hash-only", () => {
  const episode = createEpisode({ scenarioId: "happy", maxSteps: 2 })
  episode.step({ type: "observe" })
  const done = episode.step({ type: "click-send", prompt: "secret prompt text" })
  expect(done.done).toBe(true)
  expect(() => episode.step({ type: "observe" })).toThrow(/SIMULATOR_STEP_BUDGET/)
  expect(JSON.stringify(episode.history())).not.toContain("secret prompt")
  const other = createEpisode({ scenarioId: "happy" })
  for (const type of ["evaluate", "navigate-external", "export-cookies", "solve-captcha"])
    expect(() => other.step({ type })).toThrow(/SIMULATOR_ACTION_FORBIDDEN/)
})

test("aria snapshot redaction keeps role/state, hashes names, drops refs (Playwright MCP pattern)", () => {
  const raw = [
    '- button "Send private thing" [ref=e5]',
    '- textbox "Ask anything" [active] [ref=e6]',
    '- option "Model A" [selected] [ref=e7]'
  ].join("\n")
  const redacted = redactAriaSnapshot(raw)
  expect(redacted).not.toContain("private")
  expect(redacted).not.toContain("Model A")
  expect(redacted).not.toContain("ref=")
  expect(redacted).toContain("button")
  expect(redacted).toContain("[selected]")
  expect(redactAriaSnapshot(raw)).toBe(redacted)
})

test("simulator report can never claim live proof, L-tier, or liveChatVerified", () => {
  const report = buildSimulatorReport([
    { scenarioId: "happy", outcome: "pass", dispatches: 1 },
    { scenarioId: "gate-403", outcome: "inconclusive", dispatches: 0 },
    { scenarioId: "host", outcome: "skip", dispatches: 0 }
  ], { seed: 42 })
  expect(report.provenance).toBe("simulator")
  expect(report.liveProof).toBe(false)
  expect(report.liveChatVerified).toBe(false)
  expect(report.counts).toEqual({ pass: 1, failClosed: 0, inconclusive: 1, skip: 1, fail: 0 })
  expect(JSON.stringify(report)).not.toContain("secret")
  expect(() => assertSimulatorCannotClaimLive({ ...report, liveProof: true }))
    .toThrow(/SIMULATOR_LIVE_CLAIM_FORBIDDEN/)
  expect(() => assertSimulatorCannotClaimLive({ provenance: "simulator", level: 4 }))
    .toThrow(/SIMULATOR_LIVE_CLAIM_FORBIDDEN/)
  expect(classifyEvidence("simulator")).toEqual(
    { provenance: "simulator", canProveLive: false, canProveHost: false })
  expect(classifyEvidence("installed-host-double").canProveLive).toBe(false)
  expect(classifyEvidence("live-site").canProveLive).toBe(true)
})

test("synthetic HTML is self-contained: no external URL, cookie, or token hooks", () => {
  for (const scenario of SIMULATOR_SCENARIOS) {
    const html = simulatorHtml(scenario)
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).not.toMatch(/document\.cookie|localStorage|fetch\(|XMLHttpRequest/)
    expect(html).toContain(SIMULATOR_SELECTORS.composer.slice(1))
  }
})
