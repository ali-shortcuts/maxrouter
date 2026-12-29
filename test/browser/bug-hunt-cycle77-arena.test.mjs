// Bug hunt cycle 77 (H76-4, H76-5): a timed-out Arena activation
// that lands late must never launder abandon + re-guard into
// dispatch eligibility under the wrong section, and a stacked
// capability-suffix label past the reviewed bound must strip in
// bounded (linear) time instead of blocking the event loop.
// Synthetic fixture DOM / pure fixtures only: no website traffic,
// no dispatch, no live selector anywhere.
import { test, expect } from "bun:test"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, createArenaSwitcherFixtureDom
} from "../../src/browser/arena-switcher.mjs"
import {
  assessCatalogueCompleteness, classifyModelLabel,
  createModelIdentity, stripCapabilitySuffix
} from "../../src/browser/model-identity.mjs"

const SIGNED_IN_SECTIONS = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))

const rejectsWith = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected rejection ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  return error
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

test("H76-4: late-landing activation blocks abandon + re-guard eligibility", async () => {
  const fixture = createArenaSwitcherFixtureDom({ section: "text" })
  const events = []
  let release
  fixture.setOnActivate(() => new Promise((resolve) => { release = resolve }))
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: SIGNED_IN_SECTIONS,
    driverTimeoutMs: 30, onEvent: (event) => events.push(event) })
  await switcher.guardDispatch("text")
  expect(switcher.dispatchEligible("text")).toBe(true)
  const timeout = await rejectsWith(switcher.switchTo("code"),
    "BROWSER_UI_TIMEOUT")
  expect(timeout.message).toContain("may still land")
  expect(switcher.dispatchEligible("text")).toBe(false)
  // Abandonment clears the pending switch, never the late click.
  expect(switcher.abandon().phase).toBe("idle")
  const guardError = await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  expect(guardError.innerStage).toBe("arena-modality-settle")
  expect(guardError.stopKind).toBe("driver-timeout")
  expect(guardError.nextStep).toContain("re-verified")
  expect(guardError.message).toContain("code")
  expect(switcher.dispatchEligible("text")).toBe(false)
  // Switch/resume are blocked the same way while it can still land.
  await rejectsWith(switcher.switchTo("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  // The abandoned activation lands: page is now Code, and the
  // previously guarded Text proof must stay ineligible.
  release()
  await settle()
  expect((await fixture.driver.observe()).section).toBe("code")
  expect(events.filter(
    (e) => e.type === "arena-section-activation-late-settled"))
    .toHaveLength(1)
  expect(switcher.dispatchEligible("text")).toBe(false)
  expect(switcher.dispatchEligible("code")).toBe(false)
  // Re-guard re-proves against the live section: Text refuses as
  // the wrong section, Code becomes eligible only from live proof.
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_WRONG_SECTION")
  expect(switcher.dispatchEligible("text")).toBe(false)
  const guard = await switcher.guardDispatch("code")
  expect(guard.dispatchEligible).toBe(true)
  expect(switcher.dispatchEligible("code")).toBe(true)
  expect(switcher.dispatchEligible("text")).toBe(false)
}, 10_000)

test("H76-4: late activation that settles without landing re-guards clean", async () => {
  const fixture = createArenaSwitcherFixtureDom({ section: "text" })
  let rejectActivation
  fixture.setOnActivate(() => new Promise((resolve, reject) => {
    rejectActivation = reject
  }))
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: SIGNED_IN_SECTIONS,
    driverTimeoutMs: 30 })
  await switcher.guardDispatch("text")
  await rejectsWith(switcher.switchTo("code"), "BROWSER_UI_TIMEOUT")
  switcher.abandon()
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN")
  // The click ultimately fails and the page never left Text: after
  // settlement the guard re-observes live and eligibility returns
  // only from that fresh proof.
  rejectActivation(new Error("click never landed"))
  await settle()
  expect((await fixture.driver.observe()).section).toBe("text")
  expect(switcher.dispatchEligible("text")).toBe(false)
  const guard = await switcher.guardDispatch("text")
  expect(guard.dispatchEligible).toBe(true)
  expect(switcher.dispatchEligible("text")).toBe(true)
}, 10_000)

test("H76-5: stacked capability suffixes past the bound strip bounded", () => {
  const evil = "Model" + " · untested".repeat(5000) // 55,005 chars
  let started = Date.now()
  expect(stripCapabilitySuffix(evil)).toBe("Model")
  expect(Date.now() - started).toBeLessThan(2_000)
  // A stacked forged claim still unmasks the router label.
  const auto = "Auto" + " · untested".repeat(5000)
  started = Date.now()
  expect(stripCapabilitySuffix(auto)).toBe("Auto")
  expect(classifyModelLabel(auto).kind).toBe("router")
  expect(Date.now() - started).toBeLessThan(2_000)
  // Mixed stacked families and a bare suffix stack.
  expect(stripCapabilitySuffix(
    "Kimi Max" + " (untested)".repeat(300)
      + " · tool marker proven (L4)".repeat(300))).toBe("Kimi Max")
  expect(stripCapabilitySuffix(" · untested".repeat(5000))).toBe("")
  // Glued text is never cut, however long.
  const glued = "AutoUntested" + "x".repeat(2000)
  expect(stripCapabilitySuffix(glued)).toBe(glued)
  // The catalogue/identity paths that classify every raw row stay
  // bounded on the disabled-row label that used to block ~40s+.
  const rows = [
    { value: "ok", name: "Fine Model", badges: [], disabled: false },
    { value: "evil", name: evil, badges: [], disabled: true }
  ]
  started = Date.now()
  const assessed = assessCatalogueCompleteness({ site: "g4f",
    rawRows: rows, parsedRows: [{ value: "ok", name: "Fine Model" }],
    secondReadRows: rows })
  expect(assessed.status).toBe("complete")
  expect(createModelIdentity(
    { site: "duckai", value: "v1", name: evil }).kind).toBe("named")
  expect(Date.now() - started).toBeLessThan(5_000)
}, 15_000)
