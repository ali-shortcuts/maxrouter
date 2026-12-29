import { describe, test, expect } from "bun:test"
import {
  siteById, selectorMap, requireChatMapping, mappingReport,
  CANDIDATE_MAPS, CANDIDATE_EVIDENCE_KEYS, SITE_ENTRY_GATES,
  evaluateCandidateMapping, evaluateCandidateDriverState
} from "../../src/browser/sites.mjs"
import { sendChat } from "../../src/browser/ui.mjs"

// Fixture-only candidate bundles. Selector strings below that are not
// already reviewed production selectors are synthetic shapes proving
// the gate logic; they are not proposed live selectors, no website is
// contacted, and nothing here enables dispatch.
const evidenceFor = (site) => Object.fromEntries(
  CANDIDATE_EVIDENCE_KEYS[site].map((key) => [key, true]))
const locatorSpecs = (site, extra = []) => [
  ...CANDIDATE_MAPS[site].locators.map(
    ({ slot, role, label, scope, uniqueness }) => ({ slot, role, label, scope, uniqueness })),
  ...extra]
const catalogue = (extra = {}) => ({
  entries: 122, selectable: 100, duplicateExact: 22, duplicateConflicting: 0,
  duplicateHandling: "dedupe-exact-fail-conflicting",
  disabledSemanticsProven: true, checkedSemanticsProven: true, ...extra
})
const g4fBundle = (extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: evidenceFor("g4f"),
  selectors: { ...CANDIDATE_MAPS.g4f.selectors },
  locators: locatorSpecs("g4f"),
  catalogue: catalogue({ groups: ["Favorites"] }),
  challenge: { kind: "ai-dialog", state: "human-cleared",
    driverAction: "human-wait", dispatchedTurnResent: false },
  gates: { "ai-dialog": "human-cleared" },
  ...extra
})
const T3_FIXTURE_SELECTORS = {
  composer: "textarea#chat-input",
  send: 'button[type="submit"][aria-label="Send message"]',
  newChat: 'a[href="/"]', assistant: ".fixture-assistant-answer",
  busy: 'button[aria-label="Cancel message"]', error: 'div[role="alert"]',
  modelTrigger: 'button[aria-label^="Select model"]',
  modelOptions: '[role="option"]', modelIdAttribute: "text"
}
const t3Bundle = (extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: evidenceFor("t3-chat"),
  selectors: { ...T3_FIXTURE_SELECTORS },
  locators: locatorSpecs("t3-chat", [
    { slot: "assistant", role: "group", label: "Assistant answer",
      scope: "thread surface", uniqueness: "counted" }]),
  catalogue: catalogue({
    entries: 40, selectable: 38, duplicateExact: 2,
    groups: ["Favorites", "OpenAI", "Anthropic", "Google", "xAI",
      "DeepSeek", "Moonshot", "Meta"],
    showMoreState: "expanded" }),
  challenge: { kind: "invisible-hcaptcha", state: "human-cleared",
    driverAction: "human-wait", dispatchedTurnResent: false },
  gates: { "invisible-hcaptcha": "human-cleared", "rate-limit": "absent-proven" },
  ...extra
})
const gatedBundle = (site, extra = {}) => ({
  evidenceSource: "owner-machine-isolated-browser",
  evidence: evidenceFor(site),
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
  catalogue: catalogue({ entries: 10, selectable: 10, duplicateExact: 0 }),
  challenge: { kind: site === "askai" ? "signup-trial" : "cloudflare-verifying",
    state: "human-cleared", driverAction: "human-wait",
    dispatchedTurnResent: false },
  gates: Object.fromEntries(SITE_ENTRY_GATES[site].map((gate) => [gate.id, "human-cleared"])),
  ...extra
})

describe("candidate maps and entry gates never enable production chat", () => {
  test("g4f/t3 candidates and askai/infinall gates are fail-closed inventory", () => {
    for (const id of ["g4f", "t3-chat", "askai", "infinall"]) {
      const candidate = CANDIDATE_MAPS[id]
      expect(candidate.chatMapped).toBe(false)
      expect(candidate.dispatch).toBe("fail-closed")
      expect(candidate.liveChatVerified).toBe(false)
      const report = mappingReport(siteById(id), selectorMap(siteById(id)))
      expect(report.chatReady).toBe(false)
      expect(report.liveChatVerified).toBe(false)
      expect(report.candidate).toBe(candidate)
      expect(report.entryGates).toBe(SITE_ENTRY_GATES[id])
      expect(() => requireChatMapping(selectorMap(siteById(id))))
        .toThrow("BROWSER_MAPPING_REQUIRED")
    }
    // Production maps are untouched by the candidate data.
    expect(siteById("g4f").selectors.assistant).toBeUndefined()
    expect(siteById("g4f").selectors.turn).toBeUndefined()
    expect(siteById("t3-chat").selectors.assistant).toBeUndefined()
    expect(siteById("t3-chat").selectors.modelTrigger).toBeUndefined()
    expect(siteById("askai").selectors).toEqual({})
    expect(siteById("infinall").selectors).toEqual({})
    // Candidate evidence is recorded, not hardcoded as a catalogue.
    expect(CANDIDATE_MAPS.g4f.evidence).toContain("122")
    expect(CANDIDATE_MAPS.g4f.evidence).toContain("Provider Auto")
    expect(CANDIDATE_MAPS["t3-chat"].evidence).toContain("Favorites")
    expect(CANDIDATE_MAPS["t3-chat"].selectors.assistant).toBeNull()
    expect(CANDIDATE_MAPS.askai.status).toContain("gate-only")
    expect(CANDIDATE_MAPS.infinall.status).toContain("gate-only")
  })
  test("every entry gate is human-only stop/report with forbidden driver actions", () => {
    const forbidden = (id) => SITE_ENTRY_GATES[id]
      .flatMap((gate) => gate.forbiddenActions).join(" ")
    for (const gates of Object.values(SITE_ENTRY_GATES))
      for (const gate of gates) {
        expect(gate.action).toBe("stop-report")
        expect(gate.humanOnly).toBe(true)
        expect(gate.driverMayClear).toBe(false)
        expect(gate.ownerDecisionRequired).toBe(true)
      }
    expect(forbidden("askai")).toContain("activate the 3-day trial")
    expect(forbidden("askai")).toContain("create an account")
    expect(forbidden("infinall")).toContain("accept Terms")
    expect(forbidden("infinall")).toContain("bypass Cloudflare")
    expect(forbidden("t3-chat")).toContain("solve or bypass hCaptcha")
    expect(forbidden("t3-chat")).toContain("resend")
    expect(forbidden("g4f")).toContain("click consent")
  })
  test("unsupported sites have no candidate gate", () => {
    for (const id of ["duckai", "gemma", "arena"]) {
      expect(() => evaluateCandidateMapping(id, {})).toThrow("CANDIDATE_SITE_NOT_SUPPORTED")
      expect(() => evaluateCandidateDriverState(id, {})).toThrow("CANDIDATE_SITE_NOT_SUPPORTED")
    }
  })
})

describe("complete fixture bundles are ready for review only, never dispatch", () => {
  test("g4f, t3, askai and infinall complete bundles pass the strict gate", () => {
    for (const [id, bundle] of [["g4f", g4fBundle()], ["t3-chat", t3Bundle()],
      ["askai", gatedBundle("askai")], ["infinall", gatedBundle("infinall")]]) {
      const verdict = evaluateCandidateMapping(id, bundle)
      expect(verdict.missing).toEqual([])
      expect(verdict.rejected).toEqual([])
      expect(verdict.readyForReviewedMapChange).toBe(true)
      expect(verdict.chatMapped).toBe(false)
      expect(verdict.dispatch).toBe("fail-closed")
      expect(verdict.liveChatVerified).toBe(false)
    }
  })
  test("cloud/fixture evidence and partial bundles fail closed naming the gaps", () => {
    for (const source of ["cloud-mapping-only", "fixture", "anonymous", undefined]) {
      const verdict = evaluateCandidateMapping("g4f", g4fBundle({ evidenceSource: source }))
      expect(verdict.readyForReviewedMapChange).toBe(false)
      expect(verdict.missing.join(" ")).toContain("owner-machine-isolated-browser")
    }
    const empty = evaluateCandidateMapping("t3-chat", {})
    expect(empty.readyForReviewedMapChange).toBe(false)
    expect(empty.missing).toContain("selector:assistant")
    expect(empty.missing).toContain("selector:modelOptions")
    expect(empty.missing.join(" ")).toContain("gate:invisible-hcaptcha")
    expect(empty.missing.join(" ")).toContain("challenge:invisible-hcaptcha")
    const partial = t3Bundle()
    delete partial.selectors.assistant
    partial.evidence = { ...partial.evidence, completedReplyStructure: false }
    const verdict = evaluateCandidateMapping("t3-chat", partial)
    expect(verdict.missing).toContain("selector:assistant")
    expect(verdict.missing).toContain("evidence:completedReplyStructure")
    // Unknown fields are rejected, including driver gate-clearing claims.
    expect(evaluateCandidateMapping("askai",
      gatedBundle("askai", { signupAttempted: true })).rejected.join(" "))
      .toContain("unknown submission field: signupAttempted")
    expect(evaluateCandidateMapping("infinall",
      gatedBundle("infinall", { termsAcceptedByDriver: true })).rejected.join(" "))
      .toContain("unknown submission field")
  })
})

describe("duplicates, grouped picker and provider scope fail closed", () => {
  test("g4f conflicting duplicates and zero selectable models never advertise", () => {
    const conflict = evaluateCandidateMapping("g4f", g4fBundle({
      catalogue: catalogue({ duplicateConflicting: 1 }) }))
    expect(conflict.readyForReviewedMapChange).toBe(false)
    expect(conflict.rejected.join(" ")).toContain("duplicate-conflicting")
    const empty = evaluateCandidateMapping("g4f", g4fBundle({
      catalogue: catalogue({ entries: 1, selectable: 0, duplicateExact: 0 }) }))
    expect(empty.missing.join(" ")).toContain("zero enabled values")
    const noHandling = evaluateCandidateMapping("g4f", g4fBundle({
      catalogue: catalogue({ duplicateHandling: "list-duplicates" }) }))
    expect(noHandling.missing.join(" ")).toContain("dedupe-exact-fail-conflicting")
  })
  test("provider control can never be the model picker, by selector or label", () => {
    const swapped = g4fBundle()
    swapped.selectors = { ...swapped.selectors, modelSelect: "#provider", providerSelect: "#model" }
    expect(evaluateCandidateMapping("g4f", swapped).rejected.join(" "))
      .toContain("provider-as-model")
    const same = g4fBundle()
    same.selectors = { ...same.selectors, modelSelect: "#provider" }
    expect(evaluateCandidateMapping("g4f", same).rejected.join(" "))
      .toContain("provider-as-model")
    const mislabelled = g4fBundle()
    mislabelled.locators = mislabelled.locators.map((entry) =>
      entry.slot === "providerSelect" ? { ...entry, label: "Model" } : entry)
    expect(evaluateCandidateMapping("g4f", mislabelled).rejected.join(" "))
      .toContain("providerSelect")
    const assistantOnly = g4fBundle()
    assistantOnly.selectors = { ...assistantOnly.selectors, turnMode: "assistant" }
    expect(evaluateCandidateMapping("g4f", assistantOnly).missing.join(" "))
      .toContain("turn-pair")
  })
  test("t3 partial grouped picker fails incomplete; duplicate groups rejected", () => {
    const collapsed = t3Bundle()
    collapsed.catalogue = { ...collapsed.catalogue, showMoreState: "collapsed" }
    const verdict = evaluateCandidateMapping("t3-chat", collapsed)
    expect(verdict.readyForReviewedMapChange).toBe(false)
    expect(verdict.missing.join(" ")).toContain("showMoreState")
    const dupGroups = t3Bundle()
    dupGroups.catalogue = { ...dupGroups.catalogue,
      groups: ["Favorites", "OpenAI", "favorites"] }
    expect(evaluateCandidateMapping("t3-chat", dupGroups).missing.join(" "))
      .toContain("groups")
    const conflict = t3Bundle()
    conflict.catalogue = { ...conflict.catalogue, duplicateConflicting: 2 }
    expect(evaluateCandidateMapping("t3-chat", conflict).rejected.join(" "))
      .toContain("duplicate-conflicting")
  })
})

describe("locator uniqueness and scope are strict", () => {
  test("duplicate role/label identity, page scope and wrong uniqueness reject", () => {
    const duplicate = t3Bundle()
    duplicate.locators = duplicate.locators.map((entry) =>
      entry.slot === "newChat"
        ? { ...entry, role: "button", label: "Send message", scope: "composer form" }
        : entry)
    expect(evaluateCandidateMapping("t3-chat", duplicate).rejected.join(" "))
      .toContain("duplicate role/label identity")
    const unscoped = g4fBundle()
    unscoped.locators = unscoped.locators.map((entry) =>
      entry.slot === "composer" ? { ...entry, scope: "page" } : entry)
    expect(evaluateCandidateMapping("g4f", unscoped).rejected.join(" "))
      .toContain("scope-required")
    const counted = g4fBundle()
    counted.locators = counted.locators.map((entry) =>
      entry.slot === "send" ? { ...entry, uniqueness: "counted" } : entry)
    expect(evaluateCandidateMapping("g4f", counted).rejected.join(" "))
      .toContain("uniqueness-must-be")
    const missingLocator = g4fBundle()
    missingLocator.locators = missingLocator.locators
      .filter((entry) => entry.slot !== "providerSelect")
    expect(evaluateCandidateMapping("g4f", missingLocator).missing)
      .toContain("locator-spec:providerSelect")
  })
  test("text-engine and positional candidate selectors reject", () => {
    const textEngine = t3Bundle()
    textEngine.selectors = { ...textEngine.selectors, newChat: 'a:has-text("New Chat")' }
    expect(evaluateCandidateMapping("t3-chat", textEngine).rejected.join(" "))
      .toContain("locator:newChat:locator-xpath-or-text-engine")
    const positional = t3Bundle()
    positional.selectors = { ...positional.selectors,
      assistant: ".fixture-answer:nth-child(2)" }
    expect(evaluateCandidateMapping("t3-chat", positional).rejected.join(" "))
      .toContain("locator-positional")
    const wrongTrigger = t3Bundle()
    wrongTrigger.locators = wrongTrigger.locators.map((entry) =>
      entry.slot === "modelTrigger" ? { ...entry, label: "Current model" } : entry)
    expect(evaluateCandidateMapping("t3-chat", wrongTrigger).rejected.join(" "))
      .toContain("Select model trigger")
  })
})

describe("challenge and entry gates stop the driver", () => {
  test("t3 hCaptcha present/timeout, bypass and resend all fail closed", () => {
    for (const state of ["present", "timeout", "unknown"]) {
      const bundle = t3Bundle({ challenge: { kind: "invisible-hcaptcha", state,
        driverAction: "human-wait", dispatchedTurnResent: false } })
      const verdict = evaluateCandidateMapping("t3-chat", bundle)
      expect(verdict.readyForReviewedMapChange).toBe(false)
      expect(verdict.missing.join(" ")).toContain("challenge:invisible-hcaptcha")
    }
    const bypass = t3Bundle({ challenge: { kind: "invisible-hcaptcha",
      state: "human-cleared", driverAction: "solve", dispatchedTurnResent: false } })
    expect(evaluateCandidateMapping("t3-chat", bypass).rejected.join(" "))
      .toContain("never solve")
    const resent = t3Bundle({ challenge: { kind: "invisible-hcaptcha",
      state: "human-cleared", driverAction: "human-wait", dispatchedTurnResent: true } })
    expect(evaluateCandidateMapping("t3-chat", resent).rejected.join(" "))
      .toContain("never resent")
    const dialog = g4fBundle({ gates: { "ai-dialog": "present" } })
    expect(evaluateCandidateMapping("g4f", dialog).missing.join(" "))
      .toContain("owner-decision-required")
  })
  test("askai trial and infinall terms/cloudflare need the owner decision", () => {
    for (const site of ["askai", "infinall"]) {
      const noDecision = gatedBundle(site)
      delete noDecision.gateDecision
      const verdict = evaluateCandidateMapping(site, noDecision)
      expect(verdict.readyForReviewedMapChange).toBe(false)
      expect(verdict.missing.join(" ")).toContain("owner-approved-manual-entry")
      const present = gatedBundle(site, {
        gates: Object.fromEntries(SITE_ENTRY_GATES[site]
          .map((gate) => [gate.id, "present"])) })
      expect(evaluateCandidateMapping(site, present).missing.join(" "))
        .toContain("owner-decision-required")
    }
  })
  test("driver state can never dispatch, even on a perfect observation", () => {
    const perfect = evaluateCandidateDriverState("g4f", {
      composerCount: 1, sendCount: 1, newChatCount: 1,
      catalogueSelectable: 100, duplicateConflicting: 0,
      providerValue: "auto", modelSource: "model",
      dialogPresent: false })
    expect(perfect.canDispatch).toBe(false)
    expect(perfect.action).toBe("await-reviewed-production-map")
    expect(perfect.resendAllowed).toBe(false)
    expect(perfect.liveChatVerified).toBe(false)
    const stopped = [
      ["g4f", { dialogPresent: true }, "dialog-present"],
      ["t3-chat", { challengeState: "timeout" }, "challenge-timeout"],
      ["askai", { gatePresent: true }, "entry-gate-present"],
      ["infinall", { gatePresent: true }, "entry-gate-present"],
      ["g4f", { composerCount: 2 }, "composer-count-ambiguous"],
      ["g4f", { sendCount: 0 }, "send-count-missing"],
      ["g4f", { catalogueSelectable: 0 }, "catalogue-empty"],
      ["g4f", { duplicateConflicting: 3 }, "duplicate-conflicting"],
      ["g4f", { modelSource: "provider" }, "provider-as-model"],
      ["t3-chat", { pickerGroupsComplete: false }, "grouped-picker-incomplete"],
      ["t3-chat", { dispatchedTurnState: "challenge-refused" }, "never-resent"]
    ]
    for (const [site, observation, reason] of stopped) {
      const verdict = evaluateCandidateDriverState(site, observation)
      expect(verdict.canDispatch).toBe(false)
      expect(verdict.action).toBe("stop-report")
      expect(verdict.reasons.join(" ")).toContain(reason)
    }
  })
})

// ---- Fixture round-trips through the real sendChat driver -------------
// Synthetic pages only. A candidate-shaped fixture completing proves
// extraction/counting logic, never live chat or a production map.
function fixturePage({ url, selectors, onSend }) {
  const state = { composerValue: "", answers: [], turns: [], sent: 0, sentAt: 0 }
  // Persistent composer element: the identity stamp (H61-6) is
  // written/read on this exact element across evaluate calls.
  const composerNode = { isContentEditable: false,
    get value() { return state.composerValue },
    get innerText() { return state.composerValue } }
  const control = (extra = {}) => {
    const locator = {
      filter: () => locator, first: () => locator,
      nth: (index) => control({ innerText: async () => state.answers[index] ?? "",
        locator: () => control({ count: async () => 1 }) }),
      count: async () => 1, isEditable: async () => true,
      isEnabled: async () => true, click: async () => {},
      waitFor: async () => {}, focus: async () => {},
      getAttribute: async () => null, innerText: async () => "",
      evaluate: async (fn, arg) => fn(composerNode, arg),
      evaluateAll: async (fn, arg) => fn([], arg),
      locator: () => control(),
      ...extra
    }
    return locator
  }
  const page = {
    url: () => url, isClosed: () => false,
    keyboard: { press: async () => {} },
    evaluate: async (_fn, arg) =>
      typeof arg === "string" && arg.includes("recaptcha") ? false
        : arg && typeof arg === "object" && arg.token
          ? [{ index: 0, tier: 0, disabled: false, area: 1000 }]
          : { width: 1280, height: 800 },
    locator: (selector) => {
      if (selector === selectors.turn) return control({
        count: async () => state.turns.length,
        evaluateAll: async (fn, arg) => fn(state.turns, arg) })
      if (selector === selectors.assistant) return control({
        count: async () => state.answers.length,
        evaluateAll: async (fn, arg) =>
          fn(state.answers.map((text) => ({ innerText: text })), arg) })
      if (selector === selectors.busy) return control({
        evaluateAll: async (fn, arg) => fn(
          state.sentAt && Date.now() - state.sentAt < 300
            ? [{ matches: () => false, getAttribute: () => null,
                parentElement: null, getRootNode: () => ({}) }] : [], arg) })
      if (selector === selectors.error) return control({ count: async () => 0 })
      if (selector === selectors.composer) return control({
        fill: async (text) => { state.composerValue = text } })
      if (selector === selectors.send || selector.startsWith("[data-maxrouter-send="))
        return control({ click: async () => {
          state.sent++; state.sentAt = Date.now()
          const prompt = state.composerValue
          state.composerValue = ""
          onSend(state, prompt)
        } })
      return control()
    }
  }
  return { page, state }
}
const textNode = (text) => ({ nodeType: 3, textContent: text })
const elementNode = (tagName, children) => ({
  nodeType: 1, tagName, childNodes: children,
  getBoundingClientRect: () => ({ width: 200, height: 40 }),
  matches: () => false,
  querySelectorAll: (selector) => selector.includes(".assistant")
    ? children.filter((child) => child.fixtureAnswer) : []
})
const g4fTurns = (prompt, answers) => [
  elementNode("DIV", [textNode(prompt)]),
  ...answers.map((answer) => {
    const answerNode = elementNode("DIV", [textNode(answer)])
    answerNode.fixtureAnswer = true
    return elementNode("DIV", [
      elementNode("DIV", [textNode("fixture-provider")]), answerNode])
  })
]

test("g4f candidate fixture round-trip: one assistant turn completes, surplus refuses", async () => {
  const selectors = { ...CANDIDATE_MAPS.g4f.selectors }
  const ok = fixturePage({ url: "https://g4f.dev/chat/", selectors,
    onSend: (state, prompt) => state.turns.push(...g4fTurns(prompt, ["OK"])) })
  expect(await sendChat(ok.page, siteById("g4f"), selectors,
    { prompt: "Reply with exactly: OK", timeoutMs: 10_000 })).toBe("OK")
  expect(ok.state.sent).toBe(1)
  const surplus = fixturePage({ url: "https://g4f.dev/chat/", selectors,
    onSend: (state, prompt) => state.turns.push(
      ...g4fTurns(prompt, ["Provider error: one", "Provider error: two"])) })
  await expect(sendChat(surplus.page, siteById("g4f"), selectors,
    { prompt: "Reply with exactly: OK", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_AMBIGUOUS_RESPONSE")
  expect(surplus.state.sent).toBe(1)
  // False-final silence window (~2 s/turn) exceeds bun's 5 s default.
}, 20_000)

test("t3 candidate fixture round-trip completes; production partial map refuses pre-dispatch", async () => {
  const ok = fixturePage({ url: "https://t3.chat/",
    selectors: T3_FIXTURE_SELECTORS,
    onSend: (state) => state.answers.push("OK") })
  expect(await sendChat(ok.page, siteById("t3-chat"), T3_FIXTURE_SELECTORS,
    { prompt: "Reply with exactly: OK", timeoutMs: 10_000 })).toBe("OK")
  expect(ok.state.sent).toBe(1)
  const blocked = fixturePage({ url: "https://t3.chat/",
    selectors: siteById("t3-chat").selectors,
    onSend: (state) => state.answers.push("must never land") })
  await expect(sendChat(blocked.page, siteById("t3-chat"),
    selectorMap(siteById("t3-chat")),
    { prompt: "Reply with exactly: OK", timeoutMs: 10_000 }))
    .rejects.toThrow("BROWSER_MAPPING_REQUIRED")
  expect(blocked.state.sent).toBe(0)
  expect(blocked.state.answers).toEqual([])
}, 20_000)
