// DeepSeek audit round 2 regressions (D5/D7c/D8): isolated
// discovery/ready/select and the after-fill / pre-click re-verifies
// respect quota/capacity/login/verification/site-error/Terms gates
// with precise codes and zero dispatch; the monitor records the
// DeepSeek quota gate without inventing an HTTP 429; existing-
// browser harness rows never advertise tool_call from a stored L4
// claim proven on another surface.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  discoverDeepSeekModels, selectDeepSeekMode, assertDeepSeekReady,
  sendDeepSeekChat, inspectDeepSeekTurnState, deepSeekCatalogueRows
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { createClaim, applyTierResult } from "../../src/browser/model-tests.mjs"

const BLUE = { color: "rgb(20, 90, 220)",
  backgroundColor: "rgb(220, 235, 255)", borderColor: "rgb(20, 90, 220)" }
const NEUTRAL = { color: "rgb(30, 30, 30)",
  backgroundColor: "rgb(240, 240, 240)", borderColor: "rgb(210, 210, 210)" }
const rect = (x) => ({ x, y: 0, width: 32, height: 32, left: x,
  right: x + 32, top: 0, bottom: 32, centerX: x + 16, centerY: 16 })
function scan(overrides = {}) {
  return { pathname: "/", composerCount: 1, composerRect: rect(100),
    composerValue: "", composerEditable: true,
    deepThink: { count: 1, style: NEUTRAL, rect: rect(100) },
    search: { count: 1, style: BLUE, rect: rect(200) },
    unnamedButtons: [{ rect: rect(600), animated: false },
      { rect: rect(650), animated: false }],
    newChatCount: 1, newChatRect: rect(10),
    readAloudCount: 0, usageCostCount: 0, answers: [],
    answerShapeAmbiguous: false, busy: false, animatedCount: 0,
    errorKind: null, challenge: false, loginWall: false,
    termsOverlay: false, freshHeading: true, ...overrides }
}
function fakePage(scans) {
  const queue = Array.isArray(scans) ? [...scans] : [scans]
  const state = { clicks: 0, value: "" }
  const page = {
    evaluate: async () => queue.length > 1 ? queue.shift() : queue[0],
    mouse: { click: async () => { state.clicks++ } },
    locator: () => ({ filter: () => ({
      count: async () => 1,
      fill: async (text) => { state.value = text },
      inputValue: async () => state.value }) })
  }
  return { page, state }
}
const GATES = [
  ["quota", "BROWSER_RATE_LIMITED"],
  ["capacity", "BROWSER_RATE_LIMITED"],
  ["verification", "BROWSER_LOGIN_REQUIRED"],
  ["login", "BROWSER_LOGIN_REQUIRED"],
  ["site-error", "BROWSER_SITE_ERROR"]
]
const rows = deepSeekCatalogueRows()
const searchOn = [...rows.values()]
  .find((row) => row.value === "deepseek-chat:search-on+deepthink-off")
const deepThink = [...rows.values()]
  .find((row) => row.value === "deepseek-chat:search-off+deepthink-on")

describe("D5 isolated gates: discovery/ready/select", () => {
  for (const [errorKind, code] of GATES) {
    test(`${errorKind} gate stops discovery/ready/select precisely, zero clicks`, async () => {
      for (const run of [
        (page) => discoverDeepSeekModels(page),
        (page) => assertDeepSeekReady(page),
        // deepThink differs from the surface mode, so an ungated
        // select would click both toggles.
        (page) => selectDeepSeekMode(page, deepThink)
      ]) {
        const { page, state } = fakePage(scan({ errorKind }))
        const error = await run(page).then(() => null, (e) => e)
        expect(error?.code).toBe(code)
        expect(error?.notDispatched).toBe(true)
        expect(state.clicks).toBe(0)
        if (errorKind === "quota" || errorKind === "capacity")
          expect(error?.quotaGate).toBe("limit")
      }
    })
  }
  test("terms overlay stops discovery/ready/select precisely, zero clicks", async () => {
    for (const run of [
      (page) => discoverDeepSeekModels(page),
      (page) => assertDeepSeekReady(page),
      (page) => selectDeepSeekMode(page, deepThink)
    ]) {
      const { page, state } = fakePage(scan({ termsOverlay: true }))
      const error = await run(page).then(() => null, (e) => e)
      expect(error?.code).toBe("BROWSER_TERMS_REQUIRED")
      expect(error?.notDispatched).toBe(true)
      expect(state.clicks).toBe(0)
    }
  })
  test("healthy surface still discovers, readies and selects", async () => {
    const { page } = fakePage(scan())
    expect((await discoverDeepSeekModels(page)).size).toBe(4)
    await assertDeepSeekReady(page)
    await selectDeepSeekMode(page, searchOn)
  })
})

describe("D5 precise codes after fill and before click", () => {
  for (const [errorKind, code] of GATES) {
    test(`${errorKind} appearing after fill is ${code}, not generic`, async () => {
      const { page, state } = fakePage([
        scan(), scan({ errorKind, composerValue: "hello" })])
      const error = await sendDeepSeekChat(page, siteById("deepseek"), {
        prompt: "hello", expectedAnswers: 0, expectedModel: searchOn })
        .then(() => null, (e) => e)
      expect(error?.code).toBe(code)
      expect(error?.notDispatched).toBe(true)
      expect(state.clicks).toBe(0)
    })
    test(`${errorKind} appearing before click is ${code}, not LAYOUT_CHANGED`, async () => {
      const { page, state } = fakePage([
        scan(), scan({ composerValue: "hello" }),
        scan({ errorKind, composerValue: "hello" })])
      const error = await sendDeepSeekChat(page, siteById("deepseek"), {
        prompt: "hello", expectedAnswers: 0, expectedModel: searchOn })
        .then(() => null, (e) => e)
      expect(error?.code).toBe(code)
      expect(error?.notDispatched).toBe(true)
      expect(state.clicks).toBe(0)
    })
  }
  test("terms overlay after fill / before click is TERMS_REQUIRED", async () => {
    for (const scans of [
      [scan(), scan({ termsOverlay: true, composerValue: "hello" })],
      [scan(), scan({ composerValue: "hello" }),
        scan({ termsOverlay: true, composerValue: "hello" })]
    ]) {
      const { page, state } = fakePage(scans)
      const error = await sendDeepSeekChat(page, siteById("deepseek"), {
        prompt: "hello", expectedAnswers: 0, expectedModel: searchOn })
        .then(() => null, (e) => e)
      expect(error?.code).toBe("BROWSER_TERMS_REQUIRED")
      expect(error?.notDispatched).toBe(true)
      expect(state.clicks).toBe(0)
    }
  })
})

describe("D7c monitor quota gate ground truth", () => {
  test("banner quota records deepseek-quota gate, no invented 429", () => {
    const error = Object.assign(new Error("BROWSER_RATE_LIMITED"),
      { quotaGate: "limit", notDispatched: true })
    const event = sanitizeBugEvent({ site: "deepseek", operation: "chat",
      stage: "chat-dispatch", outcome: "blocked", error,
      detail: { quotaGate: "limit" }, retry: { dispatched: false } })
    expect(event.detail.quotaGate).toBe("limit")
    expect(event.detail.gate).toBe("deepseek-quota")
    expect(event.detail.gateSignal).toBe("quota-banner")
    expect(event.detail.gateOutcome).toBe("blocked")
    expect(event.detail.httpStatus).toBeUndefined()
    expect(event.detail.cause).toBe("quota")
    expect(event.detail.nextAction).toBe("wait-then-retry-manually")
  })
  test("a real observed HTTP 429 beside the gate is still recorded", () => {
    const error = Object.assign(new Error("BROWSER_RATE_LIMITED"),
      { quotaGate: "limit", httpStatus: 429, notDispatched: true })
    const event = sanitizeBugEvent({ site: "deepseek", operation: "chat",
      stage: "chat-dispatch", outcome: "blocked", error,
      detail: { quotaGate: "limit", httpStatus: 429 },
      retry: { dispatched: false } })
    expect(event.detail.httpStatus).toBe(429)
  })
  test("inspect turn state names the quota gate in taxonomy terms", async () => {
    const { page } = fakePage(scan({ errorKind: "quota" }))
    const state = await inspectDeepSeekTurnState(page)
    expect(state.quotaGate).toBe("limit")
  })
})

async function withConfig(sites, fn) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-ds-gates-"))
  const prev = process.env.MAXROUTER_CONFIG_DIR
  const prevBrowser = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_CONFIG_DIR = dir
  process.env.MAXROUTER_BROWSER_DIR = join(dir, "browser")
  await writeFile(join(dir, "browser.json"),
    JSON.stringify({ sites }), { mode: 0o600 })
  try { return await fn(dir) } finally {
    if (prev === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = prev
    if (prevBrowser === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = prevBrowser
    await rm(dir, { recursive: true, force: true })
  }
}
function l4Claim(auth, model) {
  let claim = createClaim({ site: "deepseek", model, auth, mode: "chat" })
  for (let level = 0; level <= 4; level++)
    claim = applyTierResult(claim, { level, status: "pass",
      evidence: { dispatchCount: level >= 2 ? 1 : 0,
        counts: {}, flags: {}, hashes: {} } })
  return claim
}

describe("D8 existing-browser never advertises stored L4 tool_call", () => {
  test("models/status cap the claim; isolated surface still advertises", async () => {
    const claims = [l4Claim("guest", searchOn.id),
      l4Claim("signed-in", searchOn.id)]
    const runtimeFactory = () => ({
      models: async () => new Map([[searchOn.id, searchOn]]),
      dispose: async () => {} })
    await withConfig({ deepseek: { existingBrowser: true } }, async () => {
      const harness = new BrowserHarness({ connections: {},
        modelTestClaims: claims, runtimeFactory })
      try {
        const listed = await harness.models({ site: "deepseek" })
        expect(listed.models[0].tool_call).toBe(false)
        expect(listed.models[0].tested.toolCallClaim).toBe(false)
        const status = await harness.status({ site: "deepseek",
          model: searchOn.id, auth: "signed-in", mode: "chat" })
        expect(status.capabilities.tool_call).toBe(false)
        expect(status.tested.toolCallClaim).toBe(false)
        expect(status.readiness.toolCall.advertised).toBe(false)
      } finally { await harness.dispose() }
    })
    // Control: the same stored claim on the isolated surface (the
    // surface it was proven on) still advertises tool_call.
    await withConfig({ deepseek: { existingBrowser: false } }, async () => {
      const harness = new BrowserHarness({
        connections: { deepseek: randomUUID() },
        modelTestClaims: claims, runtimeFactory })
      try {
        const listed = await harness.models(
          { site: "deepseek", auth: "signed-in", mode: "chat" })
        expect(listed.models[0].tool_call).toBe(true)
      } finally { await harness.dispose() }
    })
  })
})
