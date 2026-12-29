// Bug-hunt cycle 28 regressions (H27-1, H27-3, H27-4, H27-6, H27-7).
//
// H27-4: an unknown challenge read (evaluate timeout/throw) was
// positive dispatch evidence after the Send click, manufacturing
// dispatch proof from a wedged read. Only a proven-visible
// challenge is evidence; unknown is neither evidence nor negative
// proof, so a delivered click with no other evidence fails
// uncertain and is never Enter-resent.
// H27-3: a chat-shaped custom map with no model picker reported
// chatReady:true (T3/AskAI/Infinall). Site readiness now requires
// a reviewed picker; missing controls name "model picker" in the
// closed bug-monitor enum and the bug report token.
// H27-7: AskAI/Infinall candidate bundles ignored challenge /
// resend evidence entirely. The challenge outcome is required and
// judged for every candidate site, and the driver-state gate
// requires proven challenge state on AskAI/Infinall too.
// H27-1: Gemma's generic picker trigger (button[aria-haspopup=
// "menu"]) resolved to a lone far profile-menu trigger and
// catalogued its menu as models. Generic triggers now need
// composer-neighbourhood proof; identity-bearing selectors keep
// resolving from a header.
// H27-6: state variants of one picker row inflated the union
// toward aria-setsize, reading never-rendered rows as complete.
// Union/position identity is the row identity only; variants
// merge keeping the strongest exclusion evidence.
// Synthetic fixtures only; no website traffic, nothing enables
// dispatch for an unmapped site.
import { test as bunTest, expect } from "bun:test"
const test = (name, fnOrOptions, maybeFn) => typeof fnOrOptions === "function"
  ? bunTest(name, fnOrOptions, maybeFn?.timeout ?? 25_000)
  : bunTest(name, maybeFn, fnOrOptions?.timeout ?? 25_000)
import {
  sendChat, selectModel, collectPickerRows
} from "../../src/browser/ui.mjs"
import {
  siteById, selectorMap, mappingReport, missingChatControls,
  siteChatMapped, requireSiteChatMapping, CANDIDATE_EVIDENCE_KEYS,
  SITE_ENTRY_GATES, evaluateCandidateMapping,
  evaluateCandidateDriverState
} from "../../src/browser/sites.mjs"
import { assessCatalogueCompleteness } from "../../src/browser/model-identity.mjs"
import { BUG_MISSING_CONTROLS, sanitizedBugRecord }
  from "../../src/browser/bug-monitor.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"

// ---- H27-4: unknown challenge read is not dispatch evidence ----
const CHAT_SELECTORS = { composer: "#c", send: "#s", newChat: "#n",
  assistant: ".a", busy: "#busy", error: ".err" }
function wedgedChallengePage() {
  // No global DOM in this fixture (see cycle39 H38-5): a leaked
  // fake document would poison usableVisible's anchor proof.
  delete globalThis.document
  delete globalThis.innerWidth
  delete globalThis.innerHeight
  delete globalThis.getComputedStyle
  const state = { composerValue: "", sent: 0, enterPresses: 0 }
  // One persistent composer element (H58-3 identity stamp): a
  // fresh object per evaluate models a remount, not a stable tab.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    set value(v) { state.composerValue = v },
    get innerText() { return state.composerValue },
    set innerText(v) { state.composerValue = v } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, count: async () => 1,
      isEditable: async () => true, isEnabled: async () => true,
      click: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async (key) => {
      if (key === "Enter") state.enterPresses++
    } },
    evaluate: async (_fn, arg) => {
      // Challenge read wedges only after the click is delivered:
      // unknown, never a proven-visible challenge.
      if (typeof arg === "string" && arg.includes("recaptcha")) {
        if (state.sent) throw new Error("Execution context was destroyed")
        return false
      }
      if (arg && typeof arg === "object" && arg.gemmaQuotaGate) return null
      if (arg && typeof arg === "object" && arg.token)
        return [{ index: 0, tier: 0, disabled: false, area: 1000 }]
      return { width: 1280, height: 800 }
    },
    locator: (selector) => {
      if (selector === CHAT_SELECTORS.assistant)
        return control({ count: async () => 0 })
      if (selector === CHAT_SELECTORS.error)
        return control({ count: async () => 0 })
      if (selector === CHAT_SELECTORS.composer)
        return control({ fill: async (text) => {
          state.composerValue = text
        } })
      if (selector === CHAT_SELECTORS.send
          || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async (options) => {
          if (options?.trial) return
          // Delivered click, no dispatch evidence follows: draft
          // retained, no busy, no answer, no site error.
          state.sent++
        } })
      return control()
    }
  }
  return { page, state }
}

test("H27-4: unknown challenge after click is not dispatch evidence; uncertain, no Enter", async () => {
  const { page, state } = wedgedChallengePage()
  const error = await sendChat(page, siteById("gemma"), CHAT_SELECTORS, {
    prompt: "hello", timeoutMs: 1000
  }).then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_TURN_UNCERTAIN")
  expect(state.sent).toBe(1)
  expect(state.enterPresses).toBe(0)
})

// ---- H27-3: chatReady requires a reviewed model picker ----
test("H27-3: chat-shaped map without picker is never chatReady", () => {
  const t3 = selectorMap(siteById("t3-chat"), { assistant: ".a" })
  const t3Report = mappingReport(siteById("t3-chat"), t3)
  expect(t3Report.chatReady).toBe(false)
  expect(t3Report.pickerReady).toBe(false)
  expect(t3Report.missing).toEqual(["model picker"])
  expect(siteChatMapped(siteById("t3-chat"), t3)).toBe(false)
  expect(() => requireSiteChatMapping(siteById("t3-chat"), t3))
    .toThrow("configure model picker")
  for (const id of ["askai", "infinall"]) {
    const chatOnly = { composer: "#c", send: "#s", newChat: "#n",
      assistant: ".a", busy: "#b" }
    const report = mappingReport(siteById(id), chatOnly)
    expect(report.chatReady, id).toBe(false)
    expect(report.missing, id).toContain("model picker")
    expect(siteChatMapped(siteById(id), chatOnly), id).toBe(false)
    // The same map with a reviewed picker is the ready shape.
    const withPicker = { ...chatOnly, modelSelect: "#model" }
    expect(mappingReport(siteById(id), withPicker).chatReady, id).toBe(true)
    expect(siteChatMapped(siteById(id), withPicker), id).toBe(true)
  }
  expect(missingChatControls({})).toContain("model picker")
  // Closed-enum propagation: monitor keeps it, report tokenizes it.
  expect(BUG_MISSING_CONTROLS).toContain("model picker")
  const event = sanitizedBugRecord("t3-chat", {
    step: "connect-confirm", outcome: "blocked",
    code: "BROWSER_MAPPING_REQUIRED",
    missingControls: ["model picker", "secret-token"] })
  expect(event.detail.missingControls).toEqual(["model picker"])
  const text = formatBugReport({ version: "0.8", verdicts: {
    "t3-chat": { site: "t3-chat", state: "blocked-other",
      nextStep: "use-isolated-browser-mode-or-wait-for-map",
      failureStreak: 1,
      lastFailure: { missingControls: ["model picker"] } } } })
  expect(text).toContain("missingControls=model-picker")
})

// ---- H27-7: AskAI/Infinall challenge/resend evidence judged ----
const gatedBundle = (site, extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: Object.fromEntries(
    CANDIDATE_EVIDENCE_KEYS[site].map((key) => [key, true])),
  gateDecision: "owner-approved-manual-entry",
  selectors: {
    composer: ".fixture-composer", send: ".fixture-send",
    newChat: ".fixture-new-chat", assistant: ".fixture-assistant",
    busy: ".fixture-busy", error: ".fixture-error",
    modelTrigger: ".fixture-model-trigger",
    modelOptions: ".fixture-model-option", modelIdAttribute: "text"
  },
  locators: [
    { slot: "composer", role: "textbox", label: "Message", scope: "chat form", uniqueness: "usable-unique" },
    { slot: "send", role: "button", label: "Send", scope: "chat form", uniqueness: "usable-unique" },
    { slot: "newChat", role: "button", label: "New chat", scope: "chat navigation", uniqueness: "usable-unique" },
    { slot: "assistant", role: "group", label: "Assistant answer", scope: "thread surface", uniqueness: "counted" },
    { slot: "busy", role: "status", label: "Generating", scope: "thread surface", uniqueness: "counted" },
    { slot: "modelTrigger", role: "button", label: "Select model", scope: "chat form", uniqueness: "usable-unique" },
    { slot: "modelOptions", role: "menuitem", label: "Model option", scope: "model menu", uniqueness: "counted" }
  ],
  catalogue: { entries: 10, selectable: 10, duplicateExact: 0,
    duplicateConflicting: 0,
    duplicateHandling: "dedupe-exact-fail-conflicting",
    disabledSemanticsProven: true, checkedSemanticsProven: true },
  challenge: { kind: site === "askai" ? "signup-trial"
      : "cloudflare-verifying",
    state: "human-cleared", driverAction: "human-wait",
    dispatchedTurnResent: false },
  gates: Object.fromEntries(SITE_ENTRY_GATES[site]
    .map((gate) => [gate.id, "human-cleared"])),
  ...extra
})

test("H27-7: askai/infinall bundles must prove challenge outcome, never resent", () => {
  for (const site of ["askai", "infinall"]) {
    const kind = site === "askai" ? "signup-trial" : "cloudflare-verifying"
    expect(evaluateCandidateMapping(site, gatedBundle(site))
      .readyForReviewedMapChange, site).toBe(true)
    const noChallenge = gatedBundle(site)
    delete noChallenge.challenge
    const missing = evaluateCandidateMapping(site, noChallenge)
    expect(missing.readyForReviewedMapChange, site).toBe(false)
    expect(missing.missing.join(" "), site)
      .toContain(`challenge:${kind}-outcome-unproven`)
    for (const challenge of [
      { kind, state: "present", driverAction: "human-wait",
        dispatchedTurnResent: false },
      { kind, state: "timeout", driverAction: "human-wait",
        dispatchedTurnResent: false },
      { kind, state: "human-cleared", driverAction: "solve",
        dispatchedTurnResent: false },
      { kind, state: "human-cleared", driverAction: "human-wait",
        dispatchedTurnResent: true },
      { kind: "ai-dialog", state: "human-cleared",
        driverAction: "human-wait", dispatchedTurnResent: false }
    ]) {
      const verdict = evaluateCandidateMapping(site,
        gatedBundle(site, { challenge }))
      expect(verdict.readyForReviewedMapChange, site).toBe(false)
      expect([...verdict.missing, ...verdict.rejected].join(" "), site)
        .toContain("challenge")
    }
    // Driver-state gate: omitted challenge state is unproven.
    const observation = { composerCount: 1, sendCount: 1,
      newChatCount: 1, catalogueSelectable: 10,
      duplicateConflicting: 0, modelSource: "model",
      gatePresent: false }
    const unproven = evaluateCandidateDriverState(site, observation)
    expect(unproven.action, site).toBe("stop-report")
    expect(unproven.reasons.join(" "), site)
      .toContain("challenge-state-unproven")
    const proven = evaluateCandidateDriverState(site,
      { ...observation, challengeState: "absent-proven" })
    expect(proven.action, site).toBe("await-reviewed-production-map")
    expect(proven.canDispatch, site).toBe(false)
  }
})

// ---- H27-1: generic trigger needs neighbourhood proof ----
function triggerPage({ triggerRect, label }) {
  const state = { clicks: 0 }
  const anchor = { getBoundingClientRect: () =>
    ({ left: 900, right: 980, top: 700, bottom: 740, width: 80, height: 40 }) }
  const node = {
    getBoundingClientRect: () => triggerRect,
    matches: () => false,
    getAttribute: () => null,
    parentElement: null,
    getRootNode: () => ({})
  }
  const page = {
    url: () => "https://gemmaai.online/chat",
    isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async () => false,
    locator: (selector) => {
      const locator = {
        filter: () => locator,
        count: async () => selector === '[role="menuitem"]' ? 0 : 1,
        isEnabled: async () => true,
        isEditable: async () => true,
        click: async () => { state.clicks++ },
        getAttribute: async () => null,
        innerText: async () => label,
        evaluate: async (fn, arg) => fn(node, arg),
        evaluateAll: async (fn, arg) => fn([], arg),
        first: () => locator,
        nth: () => locator,
        waitFor: async () => {}
      }
      return locator
    }
  }
  return { page, state, anchor }
}
async function withGeometry(anchor, run) {
  const previous = { document: globalThis.document,
    innerWidth: globalThis.innerWidth, innerHeight: globalThis.innerHeight }
  globalThis.document = { querySelectorAll: () => [anchor] }
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 800
  try { return await run() } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
}
const FAR = { left: 1100, right: 1180, top: 10, bottom: 50, width: 80, height: 40 }
const NEAR = { left: 760, right: 890, top: 700, bottom: 740, width: 130, height: 40 }

test("H27-1: lone far generic trigger is a foreign menu, never the picker", async () => {
  const selectors = { ...siteById("gemma").selectors }
  expect(selectors.modelTrigger).toBe('button[aria-haspopup="menu"]')
  const far = triggerPage({ triggerRect: FAR, label: "Sign out" })
  const error = await withGeometry(far.anchor, () =>
    selectModel(far.page, selectors,
      { value: "Sign out", name: "Sign out" })
      .then(() => null, (caught) => caught))
  expect(error?.message).toContain("BROWSER_LAYOUT_CHANGED")
  expect(error?.innerStage).toBe("model-trigger")
  expect(far.state.clicks).toBe(0)
  // Same generic trigger in the composer neighbourhood resolves.
  const near = triggerPage({ triggerRect: NEAR, label: "Gemma 4 26B" })
  await withGeometry(near.anchor, () =>
    selectModel(near.page, selectors,
      { value: "Gemma 4 26B", name: "Gemma 4 26B" }))
  // Identity-bearing selector keeps resolving from a header.
  const header = triggerPage({ triggerRect: FAR, label: "Model A" })
  await withGeometry(header.anchor, () =>
    selectModel(header.page,
      { ...selectors,
        modelTrigger: 'button[data-testid="model-picker-button"]' },
      { value: "Model A", name: "Model A" }))
})

// ---- H27-6: union variants never fill aria-setsize ----
const pickerRow = (value, name, extra = {}) => ({
  value, name, badges: [], disabled: false, upgrade: false,
  locked: false, checked: false, posinset: null, setsize: null,
  ...extra
})
function pickerPage(rowsOrWindows, setSize) {
  const windows = Array.isArray(rowsOrWindows[0])
    ? rowsOrWindows : [rowsOrWindows]
  const rows = windows[0]
  let read = 0
  const probe = {
    rendered: rows.length, setSize, setSizes: [setSize],
    hasPosinset: false, maxPosinset: null, posinsets: [],
    scrollable: false, scrollTop: null, scrollHeight: null,
    clientHeight: null, atBottom: true, canScrollDown: false,
    clipped: false, spacer: false, transformed: false,
    bottomGap: false, windowSignals: [], checkedValues: [],
    scrolled: false,
    filter: { present: false, count: 0, prefilled: false,
      composerInsideMenu: false, filterIsComposer: false,
      chips: { present: false, labels: [], activeLabels: [] } }
  }
  const locator = {
    filter: () => locator,
    evaluateAll: async () => ({
      rows: windows[Math.min(read++, windows.length - 1)], probe })
  }
  return { locator: () => locator, evaluate: async () => false }
}
const PICKER_SELECTORS = { composer: "#c", send: "#s",
  modelTrigger: "#t", modelOptions: '[role="menuitem"]',
  modelIdAttribute: "data-testid" }

test("H27-6: state variants of one row do not fill aria-setsize", async () => {
  const rows = [
    pickerRow("a", "Alpha"),
    pickerRow("x", "Xray", { locked: true, badges: ["Pro"] }),
    pickerRow("x", "Xray", { upgrade: true, badges: ["Upgrade"] })
  ]
  const error = await collectPickerRows(
    pickerPage(rows, 3), PICKER_SELECTORS,
    { settleMs: 1, stabilityMs: 1 })
    .then(() => null, (caught) => caught)
  expect(error?.message).toContain("BROWSER_CATALOGUE_INCOMPLETE")
  // Same accounting in the completeness assessment.
  const assessed = assessCatalogueCompleteness({
    rawRows: rows, parsedRows: [{ value: "a", name: "Alpha" }],
    secondReadRows: rows, setSize: 3 })
  expect(assessed.complete).toBe(false)
  expect(assessed.counts.missingFromSetSize).toBe(1)
  expect(assessed.reasons.map((reason) => reason.code))
    .toContain("virtualized-incomplete")
})

test("H27-6: variants merge keeping strongest exclusion evidence", async () => {
  // Same row selectable in one window, locked in the next: one
  // position, merged with the exclusion evidence retained.
  const windows = [
    [pickerRow("a", "Alpha"), pickerRow("b", "Beta")],
    [pickerRow("a", "Alpha", { locked: true, badges: ["Pro"] }),
      pickerRow("b", "Beta")]
  ]
  const collected = await collectPickerRows(
    pickerPage(windows, 2), PICKER_SELECTORS,
    { settleMs: 1, stabilityMs: 1 })
  expect(collected.complete).toBe(true)
  expect(collected.rawRows).toHaveLength(2)
  const alpha = collected.rawRows.find((row) => row.value === "a")
  expect(alpha.locked).toBe(true)
  expect(alpha.badges).toContain("Pro")
})
