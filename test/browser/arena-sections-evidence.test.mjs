// Arena sections evidence lane: signed-in structural evidence
// (f8bdb87) turned into fail-closed safeguards. Synthetic fixtures
// only: no website traffic, no sign-in, no guessed selectors, no
// dispatch. Tool-turn tests prove decision logic for the marker
// bridge in an agent environment, never a live Arena model.
import { test, expect } from "bun:test"
import {
  ARENA_CAPTURE_PHASES, ARENA_TERMS_STOP_CODE,
  classifyArenaMenuCapture, sanitizeArenaTriggerCaptures,
  deriveArenaCapturePhase, verifyArenaCaptureScope,
  validateArenaSideBySideMentions, classifyArenaTermsGate,
  planArenaToolTurnSection
} from "../../src/browser/arena-evidence.mjs"
import {
  arenaMenuMetadata, arenaTriggerMetadata, arenaModelInventory,
  arenaInspectionCommand, ARENA_STOP_CODES
} from "../../bin/inspect-arena-menus.mjs"
import { sanitizedBugRecord, classifyBugCode, classifyBugError }
  from "../../src/browser/bug-monitor.mjs"
import {
  validateArenaObservation, classifyArenaStop, evaluateArenaSection,
  arenaSectionIdentity
} from "../../src/browser/arena-switcher.mjs"
import { routeArenaRequest } from "../../src/browser/arena-routing.mjs"
import {
  normalizeToolRequest, classifySiteToolResponse,
  toolCallRepairPrompt, TOOL_CALL_OPEN, TOOL_CALL_CLOSE
} from "../../src/browser/tool-calls.mjs"
import { buildCheckpoint, validateCheckpoint }
  from "../../src/browser/checkpoint.mjs"
import { messageKeys } from "../../src/browser/conversations.mjs"

const row = (label, extra = {}) => ({ label, role: "option",
  disabled: false, selected: false, locked: false, upgrade: false, ...extra })

test("menu roles + picker classification: filters are not models or modality", () => {
  const picker = classifyArenaMenuCapture({
    kind: "model", role: "dialog", label: "Text Models",
    options: [row("Text", { role: "button" }), row("Code", { role: "button" }),
      row("Image", { role: "button" }), row("Search", { role: "button" }),
      row("Max Router", { selected: true }), row("gemini-3.8-flash-high")]
  })
  expect(picker.kind).toBe("model")
  expect(picker.state).toBe("proven")
  expect(picker.filterLabels).toEqual(["Text", "Code", "Image", "Search"])
  expect(picker.modelLabels).toEqual(["Max Router", "gemini-3.8-flash-high"])
  expect(picker.roleCounts).toMatchObject({ button: 4, option: 2 })
  // Exact "Search" is a picker filter spelling, never Web Search modality.
  const ambiguous = classifyArenaMenuCapture({ role: "menu", label: null,
    options: [row("Text"), row("Code"), row("Search")] })
  expect(ambiguous.kind).toBe("unknown")
  expect(ambiguous.state).toBe("ambiguous")
  const modality = classifyArenaMenuCapture({ role: "listbox", label: null,
    options: [row("Auto", { selected: true }), row("Text"), row("Code"),
      row("Web Search"), row("Image"), row("Video")] })
  expect(modality).toMatchObject({ kind: "modality", state: "proven" })
  const mode = classifyArenaMenuCapture({ role: "radiogroup", label: null,
    options: [row("Chat", { role: "radio", selected: true }),
      row("Agent", { role: "radio" })] })
  expect(mode).toMatchObject({ kind: "mode", state: "proven" })
  // Unknown container role cannot prove a picker, however model-shaped.
  const noRole = classifyArenaMenuCapture({ role: "private-role", label: "Text Models",
    options: [row("Max Router")] })
  expect(noRole.state).not.toBe("proven")
  expect(JSON.stringify(noRole)).not.toContain("private-role")
})

test("inspector metadata: role/attribute counts and filter separation, no values", () => {
  const makeNode = (tagName, attrs = {}, textContent = "", children = []) => ({
    tagName: tagName.toUpperCase(), textContent, disabled: false,
    getAttribute: (name) => attrs[name] ?? null,
    getClientRects: () => [{}], matches: () => false,
    querySelectorAll: () => children
  })
  const children = [
    makeNode("button", { "aria-pressed": "true" }, "Text"),
    makeNode("button", {}, "Code"), makeNode("button", {}, "Image"),
    makeNode("button", {}, "Search"),
    makeNode("div", { role: "option", "data-model-id": "secret-id",
      "aria-selected": "true", "aria-setsize": "20", "aria-posinset": "1" }, "Max Router"),
    makeNode("div", { role: "option", "data-model-id": "secret-2",
      "aria-setsize": "20", "aria-posinset": "2" }, "gemini-3.8-flash-high")
  ]
  const [menu] = arenaMenuMetadata([
    makeNode("div", { role: "dialog", "aria-label": "Text Models" }, "", children)])
  expect(menu.kind).toBe("model")
  expect(menu.options.map((o) => o.label))
    .toEqual(["Max Router", "gemini-3.8-flash-high"])
  expect(menu.filterLabels).toEqual(["Text", "Code", "Image", "Search"])
  expect(menu.classification).toMatchObject({ kind: "model", state: "proven" })
  expect(menu.roleCounts).toMatchObject({ button: 4, option: 2 })
  expect(menu.attributeCounts).toMatchObject({
    ariaSelected: 1, ariaPressed: 1, dataModelMarker: 2,
    ariaSetSize: 2, ariaPosInset: 2 })
  expect(JSON.stringify(menu)).not.toContain("secret")
  // Mixed filter+modality vocabulary, no picker context: unknown/
  // ambiguous through arenaMenuMetadata itself, Search row retained.
  const [mixed] = arenaMenuMetadata([
    makeNode("div", { role: "menu" }, "", [
      makeNode("button", {}, "Text"), makeNode("button", {}, "Code"),
      makeNode("button", {}, "Search")])])
  expect(mixed.kind).toBe("unknown")
  expect(mixed.classification).toMatchObject({ kind: "unknown", state: "ambiguous" })
  expect(mixed.options.map((o) => o.label)).toEqual(["Text", "Code", "Search"])
})

test("trigger/attribute/phase capture: exact vocabulary, presence only", () => {
  const triggers = sanitizeArenaTriggerCaptures([
    { label: "Chat", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: false } },
    { label: "Text", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: true } },
    { label: "Max Router", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: true, ariaControls: true } },
    { label: "Stop", role: "button", attributes: {} },
    { label: "Ask followup", role: "textbox", attributes: {} },
    { label: "private@example.test", role: "button", attributes: { ariaLabel: "secret" } },
    { label: "Chat", role: "private-role", attributes: { dataValue: "secret" } }
  ])
  expect(triggers.map((t) => t.kind)).toEqual(
    ["mode", "modality", "model", "stop", "followup"])
  expect(triggers[2].attributes).toEqual(
    { ariaHaspopup: true, ariaExpanded: true, ariaControls: true })
  expect(JSON.stringify(triggers)).not.toContain("secret")
  expect(JSON.stringify(triggers)).not.toContain("private")

  const makeNode = (attrs, text) => ({ tagName: "BUTTON", textContent: text,
    disabled: false, getAttribute: (n) => attrs[n] ?? null,
    getClientRects: () => [{}], matches: () => false })
  const captured = arenaTriggerMetadata([
    makeNode({ "aria-haspopup": "listbox", "aria-expanded": "true" }, "Max Router"),
    makeNode({ "aria-label": "Generating..." }, ""),
    makeNode({}, "Owner Private Name")
  ])
  expect(captured.map((t) => t.kind)).toEqual(["model", "generating"])
  expect(JSON.stringify(captured)).not.toContain("Private")

  expect(ARENA_CAPTURE_PHASES).toContain("terms-gate")
  expect(deriveArenaCapturePhase({ termsDialog: true, generating: true }))
    .toMatchObject({ phase: "terms-gate", state: "proven" })
  expect(deriveArenaCapturePhase({ generating: true, stopControl: true }))
    .toMatchObject({ phase: "generating", state: "proven" })
  expect(deriveArenaCapturePhase({ answerActions: true, followupComposer: true }))
    .toMatchObject({ phase: "followup-ready", state: "proven" })
  expect(deriveArenaCapturePhase({ generating: true, followupComposer: true }).state)
    .toBe("ambiguous")
  expect(deriveArenaCapturePhase({})).toMatchObject({ phase: "unknown", state: "unknown" })
})

test("scope verification: view/path/mode/modality/filter/auth must agree", () => {
  expect(verifyArenaCaptureScope({ view: "text", path: "/text", mode: "Chat",
    modality: "Text", filter: "Text", authState: "signed-in" }))
    .toMatchObject({ ok: true, code: null })
  // A Code filter inside the picker never proves Code modality scope.
  expect(verifyArenaCaptureScope({ view: "text", path: "/text", mode: "Chat",
    modality: "Text", filter: "Code", authState: "signed-in" }).ok).toBe(false)
  expect(verifyArenaCaptureScope({ view: "code", path: "/text", mode: "Chat",
    modality: "Code", filter: "Code", authState: "signed-in" }).ok).toBe(false)
  expect(verifyArenaCaptureScope({ view: "text", path: "/text/direct", mode: "Chat",
    modality: "Text", filter: null, authState: "signed-in" }))
    .toMatchObject({ ok: false, aliasPath: true })
  expect(verifyArenaCaptureScope({ view: "text", path: "/text", mode: "Agent",
    modality: "Text", filter: "Text", authState: "signed-in" }).ok).toBe(false)
  expect(verifyArenaCaptureScope({ view: "text", path: "/text", mode: "Chat",
    modality: "Text", filter: "Text", authState: "guest" }).ok).toBe(false)
  expect(verifyArenaCaptureScope({ view: "side", path: "/side-by-side",
    mode: "Chat", modality: "Text", filter: null, authState: "signed-in",
    mentions: ["gemini-3.8-flash-high", "Max Router"] }).ok).toBe(true)
  expect(verifyArenaCaptureScope({ view: "side", path: "/side-by-side",
    mode: "Chat", modality: "Text", filter: null, authState: "signed-in",
    mentions: ["a", "b", "c"] }).ok).toBe(false)
})

test("@ side-by-side remodel: ordered mentions up to 2, never merged/tool route", () => {
  const pair = validateArenaSideBySideMentions(
    ["gemini-3.8-flash-high", "Max Router"])
  expect(pair).toMatchObject({ ok: true, entry: "@", mentionCount: 2,
    dispatchAllowed: false, attributionMapped: false, voteRequirement: "unknown" })
  expect(pair.mentions[1]).toMatchObject({ label: "Max Router", kind: "router",
    orchestratorChosen: true, backendModelClaim: false })
  expect(pair.scopeKey).toMatch(/^arena-scope-[0-9a-f]{32}$/)
  const reversed = validateArenaSideBySideMentions(
    ["Max Router", "gemini-3.8-flash-high"])
  expect(reversed.scopeKey).not.toBe(pair.scopeKey)
  for (const bad of [[], ["only-one"], ["a", "b", "c"], ["a", "a"], ["Model"], [null, "b"]])
    expect(validateArenaSideBySideMentions(bad).ok).toBe(false)
  const identity = arenaSectionIdentity("side-by-side", {
    mentions: [{ label: "gemini-3.8-flash-high" }, { label: "Max Router" }],
    accountState: "signed-in",
    accountFingerprint: `arena-account-${"a".repeat(64)}` })
  expect(identity.entry).toBe("@")
  expect(identity.mentions.map((m) => m.label))
    .toEqual(["gemini-3.8-flash-high", "Max Router"])
  expect(() => arenaSectionIdentity("side-by-side",
    { mentions: [{ label: "only-one" }], accountState: "signed-in",
      accountFingerprint: `arena-account-${"a".repeat(64)}` }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  // Signed-in without the account fingerprint fails closed.
  expect(() => arenaSectionIdentity("side-by-side", {
    mentions: [{ label: "gemini-3.8-flash-high" }, { label: "Max Router" }],
    accountState: "signed-in" }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
})

test("Terms stop: human choice only, coded everywhere, never auto-accepted", () => {
  expect(classifyArenaTermsGate({ termsDialog: true })).toMatchObject({
    kind: "terms-gate", code: ARENA_TERMS_STOP_CODE,
    action: "owner-terms-choice", autoAccept: false,
    dispatchAllowed: false, resendAllowed: false })
  expect(classifyArenaTermsGate({ termsDialog: false })).toBeNull()
  expect(ARENA_STOP_CODES.termsGate).toBe("ARENA_STOP_TERMS_GATE")
  expect(arenaInspectionCommand("terms"))
    .toEqual({ action: "stop", stopCode: "ARENA_STOP_TERMS_GATE" })
  const stopped = arenaModelInventory([], { stopCode: ARENA_STOP_CODES.termsGate })
  expect(stopped.ownerMappingReady).toBe(false)
  expect(stopped.guidance[0].instruction).toContain("Terms")
  expect(stopped.guidance[0].instruction).toContain("never auto-accept")
  expect(classifyBugCode("ARENA_STOP_TERMS_GATE"))
    .toEqual({ errorClass: "terms-gate", httpStatus: null })
  // Exact monitor taxonomy: a Terms gate is terms-required/manual
  // (human choice only), not the generic human-required bucket.
  expect(classifyBugError(new Error("BROWSER_ARENA_TERMS_GATE: x")))
    .toMatchObject({ class: "terms-required", retrySafety: "manual" })
  const obs = validateArenaObservation({ section: "text", candidates: [],
    turnState: "between-turns", busy: false, draftPresent: false,
    challenge: false, rateLimited: false, locked: false,
    loginRequired: false, termsRequired: false,
    accountState: "signed-in", termsGate: true })
  expect(classifyArenaStop(obs)).toMatchObject({ kind: "terms-gate",
    code: "BROWSER_ARENA_TERMS_GATE", action: "owner-terms-choice" })
  const routed = routeArenaRequest({ explicitSection: "text",
    explicitModelLabel: "gemini-3.8-flash-high", tools: [{ name: "edit_file" }],
    availability: { mappedSections: ["text"], termsGate: true,
      sectionLabels: { text: ["gemini-3.8-flash-high"] } } })
  expect(routed).toMatchObject({ action: "fail-closed",
    code: "ARENA_TERMS_GATE", dispatchAllowed: false })
})

test("bug route/phase/counts: allowlisted Arena context, secrets dropped", () => {
  const event = sanitizedBugRecord("arena", {
    step: "inspector-capture", section: "text", outcome: "observed",
    route: "text", phase: "picker-open",
    counts: { menuCount: 3, optionCount: 20, selectedCount: 1,
      triggerCount: 3, mentionCount: 0, secretCount: 9 },
    dispatchCount: 0 })
  expect(event.detail.route).toBe("text")
  expect(event.detail.phase).toBe("picker-open")
  expect(event.detail.arenaCounts).toEqual({ menuCount: 3, optionCount: 20,
    selectedCount: 1, triggerCount: 3, mentionCount: 0 })
  const forged = sanitizedBugRecord("arena", { step: "inspector-capture",
    outcome: "observed", route: "https://evil.test/x", phase: "private phase",
    counts: { menuCount: -1, optionCount: 1.5 } })
  expect(forged.detail.route).toBeUndefined()
  expect(forged.detail.phase).toBeUndefined()
  expect(JSON.stringify(forged)).not.toContain("evil")
})

test("section switcher axes: mode/modality/mentions validated, mismatch is drift", () => {
  const obs = validateArenaObservation({ section: "code",
    candidates: [{ section: "code", label: "Code", active: true,
      disabled: false, locked: false }],
    turnState: "between-turns", busy: false, draftPresent: false,
    challenge: false, rateLimited: false, locked: false,
    loginRequired: false, termsRequired: false, termsGate: false,
    accountState: "signed-in",
    mode: "Chat", modality: "Text", mentions: [] })
  const verdict = evaluateArenaSection("code", obs)
  expect(verdict.ok).toBe(false)
  expect(verdict.reasons.join(" ")).toContain("modality")
  expect(() => validateArenaObservation({ candidates: [], mode: "Battle" }))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  expect(() => validateArenaObservation({ candidates: [],
    mentions: [{ label: "a" }, { label: "b" }, { label: "c" }] }))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
})

const toolTools = [{ type: "function", function: { name: "edit_file",
  parameters: { type: "object", properties: { path: { type: "string" },
    content: { type: "string" } }, required: ["path", "content"],
    additionalProperties: false } } }]

test("tool turns: Text<->Code switch only between tool turns, marker re-instructed", () => {
  const plan = planArenaToolTurnSection({ fromSection: "text", toSection: "code",
    modelLabel: "gemini-3.8-flash-high", labelObservedInTarget: true,
    mappedSections: ["text", "code"], toolPhase: "between-tool-turns",
    pendingToolCall: null,
    checkpoint: { section: "text", phase: "ready", pendingToolCall: false } })
  expect(plan).toMatchObject({ action: "switch", dispatchAllowed: true, code: null })
  expect(plan.marker).toMatchObject({ reinstructRequired: true,
    repairStateCarries: false, nativeToolCallingClaim: false })
  expect(plan.checkpoint).toMatchObject({ reusable: false,
    newScopeRequired: true, parentLinkRequired: true })
  expect(plan.announcement).toContain("text -> code")
  for (const toolPhase of ["awaiting-tool-result", "marker-repair",
      "guard-repair", "ack-repair", "chunk-part", "generating",
      "dispatched-uncertain", "terms-gate"]) {
    const blocked = planArenaToolTurnSection({ fromSection: "text",
      toSection: "code", modelLabel: "gemini-3.8-flash-high",
      labelObservedInTarget: true, mappedSections: ["text", "code"],
      toolPhase, pendingToolCall: toolPhase === "awaiting-tool-result" })
    expect(blocked.dispatchAllowed).toBe(false)
    expect(blocked.action).toBe("fail-closed")
  }
  // Repair continuation stays in the same section/scope; it never switches.
  const repair = planArenaToolTurnSection({ fromSection: "code", toSection: "code",
    modelLabel: "gemini-3.8-flash-high", labelObservedInTarget: true,
    mappedSections: ["code"], toolPhase: "marker-repair",
    checkpoint: { section: "code", phase: "ready",
      internalPhaseKind: "marker-repair", pendingToolCall: false } })
  expect(repair).toMatchObject({ action: "stay", dispatchAllowed: true })
  expect(repair.marker.repairStateCarries).toBe(true)
  expect(repair.checkpoint.reusable).toBe(true)
})

test("tool turns: WebSearch/SideBySide/@/Auto/Agent/Image/Video never tool-dispatch", () => {
  for (const toSection of ["search", "side-by-side", "auto", "agent",
      "image", "video", "maxrouter-label"]) {
    const plan = planArenaToolTurnSection({ fromSection: "text", toSection,
      modelLabel: "gemini-3.8-flash-high", labelObservedInTarget: true,
      mappedSections: ["text", "code", "search", "side-by-side", "auto"],
      toolPhase: "between-tool-turns",
      explicitChoice: { ownerExplicit: true, section: toSection,
        modelLabel: "gemini-3.8-flash-high" },
      mentions: ["gemini-3.8-flash-high", "Max Router"] })
    expect(plan).toMatchObject({ action: "fail-closed", dispatchAllowed: false,
      code: "ARENA_SECTION_NOT_AGENT_CANDIDATE" })
  }
})

test("tool turns: exact Max Router only on explicit owner choice + observed scope", () => {
  const base = { fromSection: "text", toSection: "text",
    modelLabel: "Max Router", labelObservedInTarget: true,
    mappedSections: ["text"], toolPhase: "between-tool-turns" }
  expect(planArenaToolTurnSection(base)).toMatchObject({
    action: "fail-closed", code: "ARENA_ROUTER_REQUIRES_OWNER_CHOICE" })
  expect(planArenaToolTurnSection({ ...base, labelObservedInTarget: false,
    explicitChoice: { ownerExplicit: true, modelLabel: "Max Router" } }))
    .toMatchObject({ action: "fail-closed", code: "ARENA_LABEL_CATALOGUE_REQUIRED" })
  const chosen = planArenaToolTurnSection({ ...base,
    explicitChoice: { ownerExplicit: true, modelLabel: "Max Router" } })
  expect(chosen).toMatchObject({ action: "stay", dispatchAllowed: true,
    modelKind: "router", backendModelClaim: false })
  // Routing agrees for the exact spaced label in Text scope.
  const routed = routeArenaRequest({ explicitSection: "text",
    explicitModelLabel: "Max Router", tools: toolTools,
    ownerChoice: { explicit: true, section: "text", modelLabel: "Max Router" },
    availability: { mappedSections: ["text"],
      sectionLabels: { text: ["Max Router", "gemini-3.8-flash-high"] } } })
  expect(routed).toMatchObject({ dispatchAllowed: true, modelKind: "router",
    targetSection: "text" })
})

test("marker/repair/checkpoint: exact envelope codes, repair bounded, hash-only", () => {
  const policy = normalizeToolRequest({ tools: toolTools, toolChoice: "required" })
  const good = `${TOOL_CALL_OPEN}\n${JSON.stringify({ name: "edit_file",
    arguments: { path: "src/app.mjs", content: "export const x = 1\n" } })}\n${TOOL_CALL_CLOSE}`
  expect(classifySiteToolResponse(good, policy)).toMatchObject({ kind: "tool-call" })
  const drifted = classifySiteToolResponse(
    good.replaceAll("MAXROUTER_TOOL_CALL", "MAXROUTER TOOL CALL"), policy)
  expect(drifted.kind).toBe("repair")
  const repairPrompt = toolCallRepairPrompt(drifted, policy, 1)
  expect(repairPrompt).toContain("No tool was executed")
  expect(toolCallRepairPrompt(drifted, policy, 99)).toBeNull()
  const checkpoint = buildCheckpoint({ siteId: "arena",
    profileId: "11111111-2222-4333-8444-555555555555",
    conversationKey: "arena-text-scope-secret", agent: "coding-agent",
    modelId: "ui-arena-text", phase: "awaiting-tool-result",
    messageKeys: messageKeys([{ role: "user", content: "edit the file" }]),
    pendingToolCall: { id: "call-1", name: "edit_file",
      argumentsText: "{\"path\":\"private\"}" },
    internalPhase: { kind: "marker-repair", markerRepairs: 1, guardRepairs: 0,
      ackRepairs: 0, sends: 2, part: null, partCount: null, promptHash: null } })
  expect(validateCheckpoint(checkpoint).phase).toBe("awaiting-tool-result")
  expect(JSON.stringify(checkpoint)).not.toContain("arena-text-scope-secret")
  expect(JSON.stringify(checkpoint)).not.toContain("private")
  // A checkpoint carrying a pending call / repair stamp blocks switching.
  const blocked = planArenaToolTurnSection({ fromSection: "text", toSection: "code",
    modelLabel: "gemini-3.8-flash-high", labelObservedInTarget: true,
    mappedSections: ["text", "code"], toolPhase: "between-tool-turns",
    checkpoint: { section: "text", phase: checkpoint.phase,
      internalPhaseKind: checkpoint.internalPhase.kind, pendingToolCall: true } })
  expect(blocked).toMatchObject({ action: "fail-closed",
    code: "ARENA_SWITCH_PENDING_TOOL_CALL" })
})

test("inventory scope evidence gates owner-mapping readiness", () => {
  const menu = (kind, options, extra = {}) => ({ kind,
    label: kind === "model" ? "Text Models" : null, role: "listbox",
    optionCount: options.length, truncated: false,
    classification: { kind, state: "proven" },
    attributeCounts: { ariaSelected: 1 },
    options: options.map((o) => typeof o === "string" ? row(o) : row(o.label, o)),
    ...extra })
  const snap = (view, modality, extra = {}) => ({ site: "arena", view,
    capturedAt: "2026-12-20T10:00:00Z",
    menus: [menu("mode", [{ label: "Chat", selected: true }, "Agent"]),
      menu("modality", [{ label: modality, selected: true },
        modality === "Text" ? "Code" : "Text"]),
      menu("model", [{ label: "Max Router", selected: true },
        "gemini-3.8-flash-high"])],
    structure: { composer: true, send: true, newChat: true, picker: true },
    ...extra })
  const bare = [snap("text", "Text"), snap("code", "Code"), snap("side", "Text")]
  const bareInv = arenaModelInventory(bare, { authState: "signed-in" })
  expect(bareInv.completeness.complete).toBe(true)
  expect(bareInv.ownerMappingReady).toBe(false)
  expect(bareInv.scopeEvidence.complete).toBe(false)
  expect(bareInv.guidance.map((g) => g.code))
    .toContain("ARENA_GUIDE_CAPTURE_SCOPE_EVIDENCE")
  const scoped = [
    snap("text", "Text", { phase: "picker-open",
      scope: { path: "/text", filter: "Text" },
      triggers: [{ label: "Chat", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Text", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Max Router", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: true } }] }),
    snap("code", "Code", { phase: "picker-open",
      scope: { path: "/code", filter: "Code" },
      triggers: [{ label: "Chat", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Code", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Max Router", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: true } }] }),
    snap("side", "Text", { phase: "picker-open",
      scope: { path: "/side-by-side", filter: null,
        mentions: ["gemini-3.8-flash-high", "Max Router"] },
      triggers: [{ label: "Chat", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Text", role: "button", attributes: { ariaHaspopup: true } },
        { label: "Max Router", role: "button", attributes: { ariaHaspopup: true, ariaExpanded: true } }] })
  ]
  const scopedInv = arenaModelInventory(scoped, { authState: "signed-in" })
  expect(scopedInv.scopeEvidence.complete).toBe(true)
  expect(scopedInv.ownerMappingReady).toBe(true)
  expect(scopedInv.byView.text.scope).toMatchObject({ ok: true, view: "text" })
})

test("matrix: every section x tool phase obeys candidate + between-turns rules", () => {
  const sections = ["text", "code", "search", "side-by-side", "auto",
    "agent", "image", "video", "maxrouter-label"]
  const phases = ["between-tool-turns", "awaiting-tool-result",
    "marker-repair", "guard-repair", "ack-repair", "chunk-part",
    "generating", "dispatched-uncertain", "terms-gate"]
  for (const toSection of sections) for (const toolPhase of phases) {
    const plan = planArenaToolTurnSection({ fromSection: "text", toSection,
      modelLabel: "gemini-3.8-flash-high", labelObservedInTarget: true,
      mappedSections: sections, toolPhase,
      explicitChoice: { ownerExplicit: true, section: toSection,
        modelLabel: "gemini-3.8-flash-high" },
      mentions: ["gemini-3.8-flash-high", "Max Router"] })
    const expectAllowed = ["text", "code"].includes(toSection)
      && (toSection === "text"
        ? ["between-tool-turns", "marker-repair", "guard-repair",
            "ack-repair"].includes(toolPhase)
        : toolPhase === "between-tool-turns")
    expect(plan.dispatchAllowed).toBe(expectAllowed)
    expect(plan.backendModelClaim).toBe(false)
    expect(plan.marker.nativeToolCallingClaim).toBe(false)
    if (!expectAllowed) expect(plan.action).toBe("fail-closed")
  }
})

test("matrix: menu classification never guesses mixed vocabularies", () => {
  const cases = [
    [{ role: "listbox", options: [row("Chat"), row("Agent")] }, "mode", "proven"],
    [{ role: "listbox", options: [row("Chat"), row("Text")] }, "unknown", "ambiguous"],
    [{ role: "dialog", label: "Text Models",
      options: [row("Max Router"), row("gemini-3.8-flash-high")] }, "model", "proven"],
    [{ role: "dialog", label: null,
      options: [row("Max Router"), row("gemini-3.8-flash-high")] }, "unknown", "ambiguous"],
    [{ role: "menu", options: [row("Auto"), row("Web Search")] }, "modality", "proven"],
    [{ role: "menu", options: [row("Search")] }, "filter", "proven"],
    [{ role: null, options: [row("Chat"), row("Agent")] }, "mode", "ambiguous"],
    [{ role: "listbox", options: [row("Model")] }, "unknown", "ambiguous"]
  ]
  for (const [menu, kind, state] of cases)
    expect(classifyArenaMenuCapture(menu)).toMatchObject({ kind, state })
})

test("stop precedence: challenge, then Terms, then rate/login/locked", () => {
  const base = { candidates: [], turnState: "between-turns",
    busy: false, draftPresent: false, challenge: false,
    rateLimited: false, locked: false, loginRequired: false,
    termsRequired: false, termsGate: false,
    accountState: "signed-in" }
  expect(classifyArenaStop({ ...base, challenge: true, termsGate: true,
    rateLimited: true }).kind).toBe("challenge")
  expect(classifyArenaStop({ ...base, termsGate: true, rateLimited: true,
    loginRequired: true, locked: true }).kind).toBe("terms-gate")
  expect(classifyArenaStop({ ...base, rateLimited: true }).kind)
    .toBe("rate-limited")
})

test("inspector capture snapshot carries triggers/phase/scope, read-only", async () => {
  const { captureArenaMenuSnapshot } =
    await import("../../bin/inspect-arena-menus.mjs")
  const page = {
    url: () => "https://arena.ai/text",
    evaluate: async () => false,
    locator: (selector) => ({
      evaluateAll: async (fn) => selector.includes("aria-haspopup")
        ? fn([{ tagName: "BUTTON", textContent: "Max Router",
            disabled: false, getClientRects: () => [{}],
            getAttribute: (n) => ({ "aria-haspopup": "listbox",
              "aria-expanded": "true" })[n] ?? null }])
        : [],
      filter: () => ({ count: async () => 0 })
    })
  }
  const snap = await captureArenaMenuSnapshot(page)
  expect(snap.view).toBe("text")
  expect(snap.scope.path).toBe("/text")
  expect(snap.triggers).toHaveLength(1)
  expect(snap.triggers[0]).toMatchObject({ kind: "model", label: "Max Router" })
  expect(snap.phase).toBe("unknown")
})

test("picker classification proves alertdialog/tree/grid containers and treeitem rows", () => {
  for (const role of ["alertdialog", "tree", "grid"]) {
    const picker = classifyArenaMenuCapture({
      kind: "model", role, label: "Text Models",
      options: [row("Max Router", { role: "treeitem", selected: true }),
        row("gemini-3.8-flash-high", { role: "treeitem" })]
    })
    expect(picker.state).toBe("proven")
    expect(picker.containerRole).toBe(role)
    expect(picker.roleCounts).toMatchObject({ treeitem: 2 })
  }
})

test("mentions command declares the ordered @ pair with exact casing", () => {
  expect(arenaInspectionCommand("mentions Max Router | gemini-3.8-flash-high"))
    .toEqual({ action: "declare-mentions",
      mentions: ["Max Router", "gemini-3.8-flash-high"] })
  expect(arenaInspectionCommand("mentions Only One"))
    .toEqual({ action: "declare-mentions", mentions: ["Only One"] })
})
