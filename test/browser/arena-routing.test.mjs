import { test, expect } from "bun:test"
import {
  ARENA_ROUTING_SECTIONS, arenaRoutingSection, parseArenaRoutingHints,
  classifyArenaRequest, routeArenaRequest, arenaConversationScope
} from "../../src/browser/arena-routing.mjs"
const FP = `arena-account-${"a".repeat(64)}`

// Lane A: Arena modality routing decision logic only. Synthetic inputs,
// no website traffic, no dispatch. Production Arena is unmapped, so the
// default decision must fail closed even when the route target is clear.
const MAPPED = { mappedSections: ["text", "code", "side-by-side", "search", "auto", "agent"],
  sectionLabels: { text: ["MaxRouter", "fixture-coder-1"],
    code: ["MaxRouter", "fixture-coder-1"] } }

test("taxonomy covers every Arena section with evidence state fail-closed", () => {
  expect(ARENA_ROUTING_SECTIONS.map((s) => s.id)).toEqual(
    ["text", "code", "side-by-side", "search", "auto", "agent", "maxrouter-label", "image", "video"])
  for (const section of ARENA_ROUTING_SECTIONS) {
    expect(section.chatMapped).toBe(false)
    expect(section.dispatch).toBe("fail-closed")
    expect(section.evidenceState).toContain("unmapped")
    expect(section.purpose.length).toBeGreaterThan(10)
  }
  expect(arenaRoutingSection("code").codingSuitability).toBe("primary")
  expect(arenaRoutingSection("text").codingSuitability).toBe("suitable")
  expect(arenaRoutingSection("text").modelChoice).toBe("selectable-label")
  expect(arenaRoutingSection("code").modelChoice).toBe("selectable-label")
  for (const id of ["auto", "agent", "maxrouter-label"]) {
    expect(arenaRoutingSection(id).modelChoice).toBe("orchestrator-chosen")
    expect(arenaRoutingSection(id).requiresExplicitOwnerChoice).toBe(true)
    expect(arenaRoutingSection(id).backendModelClaim).toBe(false)
  }
  expect(arenaRoutingSection("side-by-side").kind).toBe("comparison-surface")
  expect(arenaRoutingSection("side-by-side").namedModelAllowed).toBe(false)
  expect(arenaRoutingSection("search").label).toBe("Web Search")
  expect(arenaRoutingSection("search").codingSuitability).toBe("unsuitable")
  expect(() => arenaRoutingSection("battle")).toThrow("INVALID_ARENA_SECTION")
  expect(() => arenaRoutingSection("Max")).toThrow("INVALID_ARENA_SECTION")
  expect(Object.isFrozen(ARENA_ROUTING_SECTIONS)).toBe(true)
})

test("default evidence: clear route target, dispatch still fail-closed unmapped", () => {
  const decision = routeArenaRequest({ intent: "coding" })
  expect(decision.targetSection).toBe("code")
  expect(decision.action).toBe("fail-closed")
  expect(decision.dispatchAllowed).toBe(false)
  expect(decision.code).toBe("ARENA_SECTION_UNMAPPED")
})

test("coding and debug route to Code, stay in Text/Code without switching", () => {
  for (const intent of ["coding", "debug"]) {
    const d = routeArenaRequest({ intent, availability: MAPPED })
    expect(d.targetSection).toBe("code")
    expect(d.dispatchAllowed).toBe(true)
  }
  const stayText = routeArenaRequest({ intent: "coding", availability: MAPPED,
    current: { section: "text", turnState: "idle" } })
  expect(stayText.action).toBe("stay")
  expect(stayText.targetSection).toBe("text")
  const fromSearch = routeArenaRequest({ intent: "debug", availability: MAPPED,
    current: { section: "search", turnState: "between-turns" } })
  expect(fromSearch.action).toBe("switch")
  expect(fromSearch.targetSection).toBe("code")
  expect(fromSearch.announcement).toContain("search")
  expect(fromSearch.announcement).toContain("code")
})

test("research/current-info routes to Search; general routes to Text", () => {
  for (const intent of ["research", "current-events"])
    expect(routeArenaRequest({ intent, availability: MAPPED }).targetSection).toBe("search")
  expect(routeArenaRequest({ hints: { needsCurrentInfo: true }, availability: MAPPED }).targetSection).toBe("search")
  // Search is a route target, never a dispatchable agent section.
  expect(routeArenaRequest({ intent: "research", availability: MAPPED }).dispatchAllowed).toBe(false)
  expect(routeArenaRequest({ intent: "general", availability: MAPPED }).targetSection).toBe("text")
  expect(routeArenaRequest({ availability: MAPPED }).targetSection).toBe("text")
})

test("comparison routes to Side-by-Side and never carries a named model", () => {
  const d = routeArenaRequest({ intent: "comparison", availability: MAPPED })
  expect(d.targetSection).toBe("side-by-side")
  expect(d.modelLabel).toBeNull()
  const named = routeArenaRequest({ intent: "comparison", availability: MAPPED,
    explicitModelLabel: "fixture-coder-1" })
  expect(named.action).toBe("fail-closed")
  expect(named.code).toBe("ARENA_COMPARISON_NO_NAMED_MODEL")
  expect(named.dispatchAllowed).toBe(false)
})

test("Auto/Agent/MaxRouter only on explicit owner choice, never inferred", () => {
  for (const section of ["auto", "agent"]) {
    const inferred = routeArenaRequest({ explicitSection: section, availability: MAPPED })
    expect(inferred.action).toBe("fail-closed")
    expect(inferred.code).toBe("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
    const owner = routeArenaRequest({ availability: MAPPED,
      ownerChoice: { section, explicit: true } })
    expect(owner.targetSection).toBe(section)
    // Candidate gate: owner choice + claimed-mapped evidence can
    // never make an orchestrator section dispatchable.
    expect(owner.dispatchAllowed).toBe(false)
    expect(owner.code).toBe("ARENA_SECTION_NOT_AGENT_CANDIDATE")
    expect(owner.backendModelClaim).toBe(false)
  }
  const label = routeArenaRequest({ explicitModelLabel: "MaxRouter", availability: MAPPED })
  expect(label.action).toBe("fail-closed")
  expect(label.code).toBe("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  const ownerLabel = routeArenaRequest({ availability: MAPPED,
    ownerChoice: { modelLabel: "MaxRouter", explicit: true },
    current: { section: "code", turnState: "idle" } })
  expect(ownerLabel.targetSection).toBe("code")
  expect(ownerLabel.modelLabel).toBe("MaxRouter")
  expect(ownerLabel.modelKind).toBe("router")
  expect(ownerLabel.backendModelClaim).toBe(false)
  // A named model cannot be promised inside an orchestrator section.
  const contradiction = routeArenaRequest({ availability: MAPPED,
    ownerChoice: { section: "auto", explicit: true }, explicitModelLabel: "fixture-coder-1" })
  expect(contradiction.code).toBe("ARENA_ORCHESTRATOR_NO_NAMED_MODEL")
})

test("explicit owner choice never bypasses unmapped evidence", () => {
  const d = routeArenaRequest({ ownerChoice: { section: "auto", explicit: true } })
  expect(d.action).toBe("fail-closed")
  expect(d.code).toBe("ARENA_SECTION_UNMAPPED")
  expect(d.dispatchAllowed).toBe(false)
})

test("switching only between turns; mid-turn and uncertain dispatch fail closed", () => {
  for (const turnState of ["in-flight", "streaming", "dispatch-uncertain"]) {
    const d = routeArenaRequest({ intent: "coding", availability: MAPPED,
      current: { section: "search", turnState } })
    expect(d.action).toBe("fail-closed")
    expect(d.code).toBe("ARENA_SWITCH_MID_TURN")
    expect(d.dispatchAllowed).toBe(false)
  }
})

test("429, 403, challenge and locked target hard-stop with no fallback", () => {
  const cases = [
    [{ rateLimited: true }, "ARENA_RATE_LIMITED"],
    [{ httpStatus: 429 }, "ARENA_RATE_LIMITED"],
    [{ httpStatus: 403 }, "ARENA_ACCESS_DENIED"],
    [{ challenge: true }, "BROWSER_CAPTCHA_REQUIRED"],
    [{ lockedSections: ["search"] }, "ARENA_SECTION_LOCKED"]
  ]
  for (const [extra, code] of cases) {
    const d = routeArenaRequest({ intent: "research",
      availability: { ...MAPPED, ...extra } })
    expect(d.action).toBe("fail-closed")
    expect(d.code).toBe(code)
    expect(d.targetSection).toBe("search") // never silently rerouted to Text
    expect(d.substitution).toBe("none")
  }
})

test("coding fallback Code->Text is announced, never silent; locked model never substituted", () => {
  const fallback = routeArenaRequest({ intent: "coding",
    availability: { mappedSections: ["text"] } })
  expect(fallback.targetSection).toBe("text")
  expect(fallback.substitution).toBe("announced-fallback")
  expect(fallback.announcement).toContain("code")
  const lockedModel = routeArenaRequest({ intent: "coding", availability: MAPPED,
    explicitModelLabel: "fixture-coder-1", lockedModelLabels: ["fixture-coder-1"] })
  expect(lockedModel.action).toBe("fail-closed")
  expect(lockedModel.code).toBe("ARENA_MODEL_LOCKED")
  expect(lockedModel.modelLabel).toBe("fixture-coder-1")
})

test("conversation/checkpoint identity is scoped per section", () => {
  const a = arenaConversationScope("code", "conv-1", FP)
  const b = arenaConversationScope("text", "conv-1", FP)
  expect(a.scopeKey).not.toBe(b.scopeKey)
  expect(a.scopeKey).not.toContain("conv-1") // hash-only
  expect(arenaConversationScope("code", "conv-1", FP).scopeKey).toBe(a.scopeKey)
  const switched = routeArenaRequest({ intent: "research", availability: MAPPED,
    current: { section: "code", turnState: "idle", conversationId: "conv-1",
      checkpointSection: "code", accountFingerprint: FP,
      checkpointAccountFingerprint: FP } })
  expect(switched.identity.newScopeRequired).toBe(true)
  expect(switched.identity.checkpointReusable).toBe(false)
  const stayed = routeArenaRequest({ intent: "coding", availability: MAPPED,
    current: { section: "code", turnState: "idle", conversationId: "conv-1",
      checkpointSection: "code", checkpointConversationId: "conv-1",
      checkpointTurnState: "completed", accountFingerprint: FP,
      checkpointAccountFingerprint: FP } })
  expect(stayed.identity.newScopeRequired).toBe(false)
  expect(stayed.identity.checkpointReusable).toBe(true)
  expect(stayed.identity.scopeKey).toBe(a.scopeKey)
})

test("metadata hints map camelCase and snake_case; unknown values fail closed", () => {
  expect(parseArenaRoutingHints({ maxrouter: { arenaSection: "code", arenaIntent: "debug" } }))
    .toEqual({ section: "code", intent: "debug" })
  expect(parseArenaRoutingHints({ arena: { arena_section: "web-search", needs_current_info: true } }))
    .toEqual({ section: "search", needsCurrentInfo: true })
  expect(() => parseArenaRoutingHints({ maxrouter: { arenaSection: "battle" } }))
    .toThrow("INVALID_ARENA_ROUTING_HINT")
  expect(() => parseArenaRoutingHints({ maxrouter: { arenaIntent: "teleport" } }))
    .toThrow("INVALID_ARENA_ROUTING_HINT")
  const viaMetadata = routeArenaRequest({ availability: MAPPED,
    metadata: { maxrouter: { arenaIntent: "research" } } })
  expect(viaMetadata.targetSection).toBe("search")
  const conflict = routeArenaRequest({ availability: MAPPED, intent: "coding",
    metadata: { maxrouter: { arenaIntent: "research" } } })
  expect(conflict.code).toBe("ARENA_ROUTING_HINT_CONFLICT")
})

test("tool-bearing agent requests need a selectable section, not comparison/search", () => {
  const tools = [{ name: "read_file" }]
  expect(routeArenaRequest({ tools, availability: MAPPED }).targetSection).toBe("code")
  for (const intent of ["comparison", "research"]) {
    const d = routeArenaRequest({ tools, intent, availability: MAPPED })
    expect(d.action).toBe("fail-closed")
    expect(d.code).toBe("ARENA_TOOLS_REQUIRE_SELECTABLE_SECTION")
  }
})

test("simulated agent requests classify from text only when no hints given", () => {
  const cases = [
    ["Fix this stack trace in app.mjs and run the tests", "code"],
    ["What is the latest news today about the release?", "search"],
    ["Compare these two answers side by side", "side-by-side"],
    ["Write a short summary of this paragraph", "text"]
  ]
  for (const [text, section] of cases) {
    expect(classifyArenaRequest(text).section).toBe(section)
    expect(routeArenaRequest({ text, availability: MAPPED }).targetSection).toBe(section)
  }
  // Explicit hints beat the text heuristic.
  expect(routeArenaRequest({ text: cases[0][0], intent: "general", availability: MAPPED })
    .targetSection).toBe("text")
  // Image/video generation is outside this text bridge.
  expect(routeArenaRequest({ intent: "image", availability: MAPPED }).code)
    .toBe("ARENA_SECTION_OUT_OF_SCOPE")
})
