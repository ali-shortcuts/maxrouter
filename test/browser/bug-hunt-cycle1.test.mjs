import { test, expect } from "bun:test"
import { createHostTurnDeadline } from "../../src/browser/turn-deadline.mjs"
import { classifyModelLabel } from "../../src/browser/model-identity.mjs"
import { selectorMap, siteById } from "../../src/browser/sites.mjs"
import { formatCliError } from "../../src/browser/cli-errors.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"
import { browserPresenceCheck, browserChannelChecks } from "../../src/doctor.mjs"

test("host-turn timeout without dispatch proof never claims not-dispatched", () => {
  const deadline = createHostTurnDeadline({ timeoutMs: 1000, clock: () => 0 })
  const error = deadline.timeoutError("host-turn")
  expect(error.notDispatched).toBeUndefined()
  expect(error.message).toContain("recorded dispatch state stands")
  expect(deadline.timeoutError("host-turn", { dispatched: false }).notDispatched).toBe(true)
})

test("acronym-prefixed Router labels classify as router, not named", () => {
  for (const label of ["GPTRouter", "LLMRouter", "AI2Router"])
    expect(classifyModelLabel({ site: "arena", name: label }).kind).not.toBe("named")
})

test("provider-as-model gate catches CSS id attribute spellings", () => {
  const g4f = siteById("g4f")
  for (const modelSelect of ['[id="provider" i]', "[id=provider i]",
    'select[id="provider" i]', '[id~="provider"]', '[id|="provider"]'])
    expect(() => selectorMap(g4f, { modelSelect })).toThrow(/INVALID_SELECTORS/)
})

test("CLI error keeps inner stage and exact next step", () => {
  const error = new Error("BROWSER_UI_TIMEOUT: deepseek-unnamed-buttons")
  error.innerStage = "deepseek-unnamed-buttons"
  const text = formatCliError(error, { fallbackCode: "BROWSER_UI_TIMEOUT", generic: "Connection setup did not finish" })
  expect(text).toContain("Inner stage: deepseek-unnamed-buttons")
  expect(text).toContain("Next:")
  const net = formatCliError(new Error("BROWSER_NETWORK_DNS_FAILED"), { fallbackCode: "BROWSER_NETWORK_DNS_FAILED", generic: "Connection failed" })
  expect(net).toContain("proxy/VPN")
})

test("bug report keeps long next step token and busy-or-done control", () => {
  const text = formatBugReport({ version: "0.8", verdicts: { g4f: {
    site: "g4f", state: "blocked-other",
    nextStep: "use-isolated-browser-mode-or-wait-for-map", failureStreak: 1,
    lastFailure: { missingControls: ["composer", "busy or done"] } } } })
  expect(text).toContain("next=use-isolated-browser-mode-or-wait-for-map")
  expect(text).toContain("missingControls=composer,busy-or-done")
})

test("doctor proven-absent browser is a failure, Edge fallback is not a warning", () => {
  expect(browserPresenceCheck({ chrome: false, msedge: false, unconfiguredSiteIds: ["duckai"] }).ok).toBe(false)
  const edge = browserPresenceCheck({ chrome: false, msedge: true, unconfiguredSiteIds: ["duckai"] })
  expect(edge.ok).toBe(true)
  expect(edge.warning).toBeFalsy()
  expect(edge.detail).toContain("falls back to Microsoft Edge")
  expect(browserChannelChecks({ msedge: false, msedgeSiteIds: ["duckai"] })[0].ok).toBe(false)
  expect(browserChannelChecks({ chrome: false, chromeSiteIds: ["duckai"] })[0].ok).toBe(false)
})
