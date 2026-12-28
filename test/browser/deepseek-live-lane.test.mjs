// DeepSeek live-lane unit regressions: isolated-driver innerStage
// precision (monitor closed enums), verification/capacity/site-error
// sub-causes, send-proof shapes mirrored from the content script,
// and enum mirroring across content/background/popup/host/monitor.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  discoverDeepSeekModels, selectDeepSeekMode, sendDeepSeekChat,
  deepSeekCatalogueRows
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { sanitizeBugEvent, BUG_AUTH_STATES }
  from "../../src/browser/bug-monitor.mjs"
import {
  EXISTING_BROWSER_AUTH_STATES, EXISTING_BROWSER_ERROR_STAGES,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"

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
  const state = { clicks: [], value: "" }
  const page = {
    evaluate: async () => queue.length > 1 ? queue.shift() : queue[0],
    mouse: { click: async (x, y) => { state.clicks.push([x, y]) } },
    locator: () => ({ filter: () => ({
      count: async () => 1,
      fill: async (text) => { state.value = text },
      inputValue: async () => state.value }) })
  }
  return { page, state }
}
const rows = deepSeekCatalogueRows()
const searchOn = [...rows.values()]
  .find((row) => row.value === "deepseek-chat:search-on+deepthink-off")
const deepThink = [...rows.values()]
  .find((row) => row.value === "deepseek-chat:search-off+deepthink-on")
const rejectOf = (promise) => promise.then(() => null, (e) => e)

describe("isolated DeepSeek innerStage precision", () => {
  test("each surface break names its exact control", async () => {
    const cases = [
      [scan({ composerCount: 0 }), "deepseek-composer"],
      [scan({ deepThink: { count: 0, style: null, rect: null } }),
        "deepseek-deepthink-toggle"],
      [scan({ search: { count: 2, style: null, rect: null } }),
        "deepseek-search-toggle"],
      [scan({ deepThink: { count: 1, rect: rect(100),
        style: { color: "rgb(220, 30, 30)" } } }),
        "deepseek-deepthink-state"],
      [scan({ search: { count: 1, rect: rect(200),
        style: { color: "rgb(220, 30, 30)" } } }),
        "deepseek-search-state"],
      [scan({ unnamedButtons: [{ rect: rect(650), animated: false }] }),
        "deepseek-send-single"],
      [scan({ unnamedButtons: [] }), "deepseek-send-none"],
      [scan({ answerShapeAmbiguous: true }), "deepseek-answers"]
    ]
    for (const [shape, stage] of cases) {
      const { page } = fakePage(shape)
      const error = await rejectOf(discoverDeepSeekModels(page))
      expect(error?.innerStage, stage).toBe(stage)
      expect(error?.notDispatched).toBe(true)
    }
  })
  test("gate banners name sub-cause, stage and monitor guidance", async () => {
    const cases = [
      ["quota", "BROWSER_RATE_LIMITED", "deepseek-quota-banner",
        "quota-limit"],
      ["capacity", "BROWSER_RATE_LIMITED", "deepseek-capacity-banner",
        "quota-limit"],
      ["verification", "BROWSER_LOGIN_REQUIRED",
        "deepseek-verification-banner", "verification-required"],
      ["login", "BROWSER_LOGIN_REQUIRED", "deepseek-login-banner",
        "session-expired"],
      ["site-error", "BROWSER_SITE_ERROR", "deepseek-site-error-banner",
        undefined]
    ]
    for (const [errorKind, code, stage, authState] of cases) {
      const { page, state } = fakePage(scan({ errorKind }))
      const error = await rejectOf(discoverDeepSeekModels(page))
      expect(error?.code).toBe(code)
      expect(error?.innerStage).toBe(stage)
      expect(error?.authState).toBe(authState)
      expect(state.clicks.length).toBe(0)
      const event = sanitizeBugEvent({ site: "deepseek",
        operation: "discovery", stage: "catalogue",
        outcome: "blocked", error, retry: { dispatched: false } })
      expect(event.detail.innerStage).toBe(stage)
      if (authState) expect(event.detail.authState).toBe(authState)
      expect(event.detail.cause).not.toBe("unknown")
      expect(event.detail.nextAction).not.toBe("send-bug-monitor-file")
    }
  })
  test("login wall and unknown mode are precise", async () => {
    const wall = fakePage(scan({ loginWall: true, composerCount: 0 }))
    const login = await rejectOf(discoverDeepSeekModels(wall.page))
    expect(login?.code).toBe("BROWSER_LOGIN_REQUIRED")
    expect(login?.authState).toBe("sign-in-page")
    const { page } = fakePage(scan())
    const model = await rejectOf(selectDeepSeekMode(page,
      { value: "deepseek-chat:turbo" }))
    expect(model?.code).toBe("BROWSER_MODEL_UNAVAILABLE")
    expect(model?.innerStage).toBe("deepseek-model")
  })
  test("send proof accepts named-attach / role-button / third-icon rows", async () => {
    // The in-page scan reports the proven send rect plus the row
    // shape; discovery and dispatch use that proof, not a raw
    // exactly-two-unnamed-buttons count.
    for (const sendProof of [
      { kind: "pair", count: 2, sendRect: rect(650) },
      { kind: "row", count: 3, sendRect: rect(650) },
      { kind: "named", count: 2, sendRect: rect(650) }
    ]) {
      const { page } = fakePage(scan({
        unnamedButtons: [{ rect: rect(650), animated: false }],
        sendProof }))
      expect((await discoverDeepSeekModels(page)).size).toBe(4)
    }
    const refused = fakePage(scan({
      unnamedButtons: [{ rect: rect(600), animated: false },
        { rect: rect(650), animated: false }],
      sendProof: { kind: null, count: 2, sendRect: null,
        reason: "deepseek-send-named-unknown" } }))
    const error = await rejectOf(discoverDeepSeekModels(refused.page))
    expect(error?.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(error?.innerStage).toBe("deepseek-send-named-unknown")
  })
  test("toggle settle polls past one 350ms sample", async () => {
    // DeepThink flips only on the third post-click scan (slow
    // styling transition); the old single 350ms re-scan failed.
    const off = scan()
    const on = scan({ deepThink: { count: 1, style: BLUE, rect: rect(100) },
      search: { count: 1, style: NEUTRAL, rect: rect(200) } })
    const mid = scan()
    const deepOn = scan({
      deepThink: { count: 1, style: BLUE, rect: rect(100) } })
    const { page, state } = fakePage(
      [off, off, mid, mid, deepOn, deepOn, on, on])
    await selectDeepSeekMode(page, deepThink)
    expect(state.clicks.length).toBe(2)
  })
  test("busy, draft and answer-count stops are precise", async () => {
    const busy = fakePage(scan({ busy: true }))
    const busyError = await rejectOf(discoverDeepSeekModels(busy.page))
    expect(busyError?.code).toBe("BROWSER_CONVERSATION_BUSY")
    expect(busyError?.innerStage).toBe("deepseek-busy")
    const draft = fakePage(scan({ composerValue: "user draft" }))
    const draftError = await rejectOf(sendDeepSeekChat(draft.page,
      siteById("deepseek"), { prompt: "hello", expectedAnswers: 0,
        expectedModel: searchOn }))
    expect(draftError?.innerStage).toBe("deepseek-composer-draft")
    expect(draft.state.clicks.length).toBe(0)
  })
})

describe("mirrored closed enums", () => {
  const NEW_STAGES = ["deepseek-deepthink-toggle", "deepseek-search-toggle",
    "deepseek-deepthink-state", "deepseek-search-state",
    "deepseek-deepthink-settle", "deepseek-search-settle",
    "deepseek-answers", "deepseek-model", "deepseek-busy",
    "deepseek-composer-draft", "deepseek-send", "deepseek-send-click",
    "deepseek-dispatch-evidence", "deepseek-answer-wait",
    "deepseek-answer-count", "deepseek-answer-too-large",
    "deepseek-quota-banner", "deepseek-capacity-banner",
    "deepseek-verification-banner", "deepseek-login-banner",
    "deepseek-site-error-banner", "deepseek-send-none",
    "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row",
    "deepseek-send-named-unknown"]
  const FILES = ["extension/content.js", "extension/background.js",
    "extension/popup.js", "src/browser/existing-browser.mjs",
    "src/browser/extension-popup.mjs", "src/browser/bug-monitor.mjs"]
  test("every new stage and authState is mirrored in all enums", () => {
    for (const file of FILES) {
      const text = readFileSync(new URL("../../" + file, import.meta.url),
        "utf8")
      for (const stage of NEW_STAGES)
        expect(text.includes(`"${stage}"`), `${file} ${stage}`).toBe(true)
      expect(text.includes(`"verification-required"`),
        `${file} verification-required`).toBe(true)
    }
    for (const stage of NEW_STAGES)
      expect(EXISTING_BROWSER_ERROR_STAGES.has(stage)).toBe(true)
    expect(EXISTING_BROWSER_AUTH_STATES.has("verification-required"))
      .toBe(true)
    expect(BUG_AUTH_STATES.includes("verification-required")).toBe(true)
    // The host validator accepts the new evidence instead of
    // rejecting the bridge reply as malformed.
    const reply = validateExistingBrowserResponse(
      { requestId: "r1", ok: false, error: "BROWSER_LOGIN_REQUIRED",
        dispatched: false, errorStage: "deepseek-verification-banner",
        authState: "verification-required" }, "r1", "discover-models")
    expect(reply.errorStage).toBe("deepseek-verification-banner")
    expect(reply.authState).toBe("verification-required")
  })
})
