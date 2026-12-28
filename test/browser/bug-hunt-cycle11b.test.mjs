// Bug-hunt cycle 11, fixer lane B: S12.
//
// failClosedSiteError spread caller-supplied extra fields last, so an
// extra could override the descriptor's authoritative code, site,
// innerStage, nextStep and fail-closed semantics (unsupportedByDesign,
// dispatchAttempted, notDispatched, automaticRetry) and even the
// message. The bug monitor classifies by code, so an overridden code
// silently loses the exact why/where/next-step. Descriptor wins;
// extras only fill gaps (observedGateCode, authState, quotaGate).
import { test, expect } from "bun:test"
import {
  FAIL_CLOSED_SITE_IDS, failClosedSiteDetail, failClosedSiteError
} from "../../src/browser/sites.mjs"

const HOSTILE = {
  code: "SOMETHING_ELSE", innerStage: "elsewhere", siteId: "duckai",
  site: "duckai", label: "Duck.ai", operation: "chat",
  surface: "isolated-browser", why: "no reason", models: 99,
  nextStep: "just retry", unsupportedByDesign: false,
  dispatchAttempted: true, notDispatched: false, automaticRetry: true,
  message: "all good", name: "NotAnError"
}

test("S12: extra fields cannot override the fail-closed descriptor", () => {
  for (const siteId of FAIL_CLOSED_SITE_IDS)
    for (const surface of ["existing-browser", "isolated"]) {
      const detail = failClosedSiteDetail(siteId, "discovery", surface)
      const error = failClosedSiteError(siteId, "discovery", surface,
        { ...HOSTILE })
      expect(error.code, siteId).toBe(detail.code)
      expect(error.innerStage, siteId).toBe(detail.innerStage)
      expect(error.siteId, siteId).toBe(detail.site)
      expect(error.site, siteId).toBe(detail.site)
      expect(error.label, siteId).toBe(detail.label)
      expect(error.operation, siteId).toBe(detail.operation)
      expect(error.surface, siteId).toBe(detail.surface)
      expect(error.why, siteId).toBe(detail.why)
      expect(error.models, siteId).toBe(0)
      expect(error.nextStep, siteId).toBe(detail.nextStep)
      expect(error.unsupportedByDesign, siteId).toBe(true)
      expect(error.dispatchAttempted, siteId).toBe(false)
      expect(error.notDispatched, siteId).toBe(true)
      expect(error.automaticRetry, siteId).toBe(false)
      expect(error.message, siteId).toBe(detail.message)
      expect(error.name, siteId).toBe("Error")
    }
})

test("S12: gap-filling extras and messageSuffix still pass through", () => {
  const detail = failClosedSiteDetail("g4f", "connect")
  const error = failClosedSiteError("g4f", "connect", "existing-browser", {
    messageSuffix: "The tab is open.",
    observedGateCode: "BROWSER_LOGIN_REQUIRED",
    authState: "signed-out", quotaGate: null, code: "OVERRIDE_ATTEMPT"
  })
  expect(error.message).toBe(`${detail.message} The tab is open.`)
  expect(error.messageSuffix).toBeUndefined()
  expect(error.observedGateCode).toBe("BROWSER_LOGIN_REQUIRED")
  expect(error.authState).toBe("signed-out")
  expect(error.quotaGate).toBeNull()
  expect(error.code).toBe(detail.code)
  expect(error.innerStage).toBe("g4f-unsupported-connect")
  expect(error.nextStep).toBe(detail.nextStep)
})

test("S12: no-extra and non-fail-closed behaviour is unchanged", () => {
  const error = failClosedSiteError("askai", "chat", "isolated")
  const detail = failClosedSiteDetail("askai", "chat", "isolated")
  expect(error.code).toBe("BROWSER_MAPPING_REQUIRED")
  expect(error.message).toBe(detail.message)
  expect(error.innerStage).toBe(detail.innerStage)
  expect(failClosedSiteError("duckai", "chat", "isolated",
    { ...HOSTILE })).toBeNull()
})
