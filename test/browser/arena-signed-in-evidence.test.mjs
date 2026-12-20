import { test, expect } from "bun:test"
import { ARENA_SIGNED_IN_EVIDENCE, SITE_SURFACES, classifyArenaPickerLabel, siteById } from "../../src/browser/sites.mjs"
import { arenaViewForUrl, ARENA_VIEWS } from "../../bin/inspect-arena-menus.mjs"

test("signed-in cloud evidence is recorded without enabling Arena dispatch", () => {
  expect(ARENA_SIGNED_IN_EVIDENCE).toMatchObject({
    date: "2026-12-20", source: "signed-in-cloud-browser", ownerMachine: false,
    chatMapped: false, dispatch: "fail-closed", liveChatVerified: false })
  expect(ARENA_SIGNED_IN_EVIDENCE.modes).toEqual(["Chat", "Agent"])
  expect(ARENA_SIGNED_IN_EVIDENCE.modalities)
    .toEqual(["Auto", "Text", "Code", "Web Search", "Image", "Video"])
  expect(ARENA_SIGNED_IN_EVIDENCE.picker).toMatchObject({
    search: true, filters: ["Text", "Code", "Image", "Search"],
    textModelsDynamic: true, textModelCountObserved: 20 })
  expect(ARENA_SIGNED_IN_EVIDENCE.lifecycle).toMatchObject({
    textPath: "/text", termsDialogOnFirstSend: true,
    busyText: "Generating...", stopControl: true,
    completedReply: true, followUpReply: true,
    answerActions: ["Like", "Dislike", "Copy"], followUpComposer: "Ask followup" })
  expect(ARENA_SIGNED_IN_EVIDENCE.sideBySide).toMatchObject({
    entry: "@", maxModels: 2, attributionMapped: false })
  expect(SITE_SURFACES.arena.signedInEvidence).toBe(ARENA_SIGNED_IN_EVIDENCE)
  expect(siteById("arena").selectors).toEqual({})
})

test("exact spaced Max Router label is selected router evidence, not a named model", () => {
  expect(classifyArenaPickerLabel("Max Router")).toMatchObject({
    label: "Max Router", kind: "router", orchestratorChosen: true, backendModelClaim: false })
  expect(ARENA_SIGNED_IN_EVIDENCE.picker.routerLabel).toMatchObject({
    label: "Max Router", selectedObserved: true, kind: "router" })
})

test("inspector recognizes signed-in Text path and retains legacy direct path", () => {
  expect(ARENA_VIEWS.text).toBe("/text")
  expect(arenaViewForUrl("https://arena.ai/text")).toBe("text")
  expect(arenaViewForUrl("https://arena.ai/text/direct/")).toBe("text")
})

test("inspector inventory recognizes exact spaced Max Router row", async () => {
  const { arenaModelInventory } = await import("../../bin/inspect-arena-menus.mjs")
  const inv = arenaModelInventory([{ site: "arena", view: "text", capturedAt: "2026-12-20T00:00:00Z",
    menus: [{ kind: "model", label: "Text Models", optionCount: 1, truncated: false,
      options: [{ label: "Max Router", role: "option", disabled: false, selected: true }] }] }])
  expect(inv.routerLabels.maxRouter).toMatchObject({ present: true, selectedViews: ["text"] })
})

test("signed-in states, picker search and lifecycle evidence keys are structured", async () => {
  const { ARENA_CANDIDATE_EVIDENCE, evaluateArenaCandidateMapping } =
    await import("../../src/browser/sites.mjs")
  expect(SITE_SURFACES.arena.stateEvidence).toMatchObject({
    generating: "observed", done: "observed", login: "observed", challenge: "observed" })
  expect(SITE_SURFACES.arena.picker.search).toContain("observed signed-in")
  for (const key of ["termsGateObserved", "busyStopLifecycle", "followUpTurnCounting"])
    expect(ARENA_CANDIDATE_EVIDENCE).toContain(key)
  const cloud = evaluateArenaCandidateMapping("Chat+Text", {
    evidenceSource: "signed-in-cloud-browser",
    evidence: Object.fromEntries(ARENA_CANDIDATE_EVIDENCE.map((k) => [k, true])),
    selectors: {} })
  expect(cloud.readyForReviewedMapChange).toBe(false)
  expect(cloud.dispatch).toBe("fail-closed")
})
