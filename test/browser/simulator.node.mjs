// Real Chromium + real sendChat/assertReady against the synthetic
// simulator page (route-fulfilled, all other requests aborted).
// Simulator evidence only: this never proves a live site or host.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { assertReady, sendChat } from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import {
  SIMULATOR_SCENARIOS, SIMULATOR_SELECTORS, simulatorHtml,
  redactAriaSnapshot, buildSimulatorReport
} from "../simulator/simulator.mjs"

process.env.MAXROUTER_BROWSER_DIR ||= join(tmpdir(), "maxrouter-simulator-diagnostics")
const site = siteById("duckai")
const byId = Object.fromEntries(SIMULATOR_SCENARIOS.map((s) => [s.id, s]))
let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MAXROUTER_TEST_CHROMIUM
      ? { executablePath: process.env.MAXROUTER_TEST_CHROMIUM } : {}),
    // Root VMs only: MAXROUTER_TEST_NO_SANDBOX=1. Production never does this.
    args: ["--disable-dev-shm-usage",
      ...(process.env.MAXROUTER_TEST_NO_SANDBOX ? ["--no-sandbox"] : [])]
  })
})
after(async () => { await browser?.close() })

async function fixture(scenario) {
  const context = await browser.newContext()
  const submissions = []
  await context.exposeBinding("recordSubmit", (_s, entry) => submissions.push(entry))
  await context.route("**/*", (route) => {
    if (route.request().url() !== site.url) return route.abort()
    if (scenario.fault === "http-403")
      return route.fulfill({ status: 403, contentType: "text/html", body: "<h1>Forbidden</h1>" })
    if (scenario.fault === "http-429")
      return route.fulfill({ status: 429, contentType: "text/html", body: "<h1>Too Many Requests</h1>" })
    return route.fulfill({ contentType: "text/html", body: simulatorHtml(scenario) })
  })
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page, submissions }
}

const results = []
async function run(id, fn) {
  const scenario = byId[id]
  const { context, page, submissions } = await fixture(scenario)
  try {
    const outcome = await fn(page)
    assert.equal(submissions.length, scenario.expectedDispatches,
      `${id}: dispatch count`)
    results.push({ scenarioId: id, outcome, dispatches: submissions.length })
  } finally { await context.close() }
}

test("simulator happy + slow-stream pass through the real driver, one dispatch each", async () => {
  await run("happy", async (page) => {
    assert.equal(await sendChat(page, site, SIMULATOR_SELECTORS,
      { prompt: "hello", timeoutMs: 20000 }), "Simulator answer")
    return "pass"
  })
  await run("slow-stream", async (page) => {
    assert.equal(await sendChat(page, site, SIMULATOR_SELECTORS,
      { prompt: "hello", timeoutMs: 20000 }), "Simulator answer")
    return "pass"
  })
})

test("simulator gates dispatch zero times and stay inconclusive", async () => {
  for (const id of ["gate-403", "gate-429", "challenge", "login-gate", "duplicate-composer"]) {
    await run(id, async (page) => {
      // 3s budget is deliberate: prep settle is deadline-capped and an
      // expired budget rechecks the gate, so every gate must fail with
      // its precise code inside the budget even on a slow Windows
      // runner — never BROWSER_HOST_TURN_TIMEOUT, never a dispatch.
      await assert.rejects(
        sendChat(page, site, SIMULATOR_SELECTORS, { prompt: "hello", timeoutMs: 3000 }),
        /BROWSER_(CAPTCHA_REQUIRED|LOGIN_REQUIRED|LAYOUT_CHANGED|UI_TIMEOUT|CATALOGUE_UNAVAILABLE)/,
        `${id}: gate must fail precise inside the 3s budget`)
      return byId[id].expectedOutcome
    })
  }
})

test("simulator dispatched faults fail closed exactly once, never replayed", async () => {
  await run("stall", async (page) => {
    await assert.rejects(sendChat(page, site, SIMULATOR_SELECTORS,
      { prompt: "hello", timeoutMs: 1200 }), /BROWSER_(RESPONSE_TIMEOUT|TURN_UNCERTAIN)/)
    return "fail-closed"
  })
  await run("ambiguous-answer", async (page) => {
    await assert.rejects(sendChat(page, site, SIMULATOR_SELECTORS,
      { prompt: "hello", timeoutMs: 5000 }), /BROWSER_AMBIGUOUS_RESPONSE/)
    return "fail-closed"
  })
  await run("error-after-dispatch", async (page) => {
    await assert.rejects(sendChat(page, site, SIMULATOR_SELECTORS,
      { prompt: "hello", timeoutMs: 5000 }), /BROWSER_SITE_ERROR/)
    return "fail-closed"
  })
})

test("redacted aria snapshot of the simulator page leaks no labels", async () => {
  const { context, page } = await fixture(byId.happy)
  try {
    await assertReady(page, site, SIMULATOR_SELECTORS)
    const snapshot = await page.locator("body").ariaSnapshot()
    const redacted = redactAriaSnapshot(snapshot)
    assert.ok(!redacted.includes("Model A"), redacted)
    assert.ok(redacted.includes("button"), redacted)
    assert.equal(redactAriaSnapshot(snapshot), redacted)
  } finally { await context.close() }
})

test("episode report is simulator provenance, never live proof", () => {
  const report = buildSimulatorReport(results, { seed: 42 })
  assert.equal(report.provenance, "simulator")
  assert.equal(report.liveProof, false)
  assert.equal(report.liveChatVerified, false)
  assert.equal(report.counts.fail, 0)
  assert.ok(report.counts.pass >= 2)
})
