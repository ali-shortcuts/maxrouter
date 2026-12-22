// Arena candidate structural map honesty: no guessed CSS/IDs,
// liveChatVerified stays false pending owner sign-in proof,
// candidate evidence only for Chat+Text/Code agent candidates.
import { test, expect } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { ARENA_CANDIDATE_MAP, ARENA_CANDIDATE_STATUS,
  ARENA_CANDIDATE_SECTIONS, canonicalArenaModelLabel,
  arenaLabelMatches } from "../../src/browser/arena-driver.mjs"
import { mappingReport, siteById, manualGoogleEvidence,
  ARENA_CANDIDATE_DRIVER } from "../../src/browser/sites.mjs"
import { modelReadiness } from "../../src/doctor.mjs"
import { createArenaProductionSwitcher }
  from "../../src/browser/arena-production.mjs"

test("candidate map structural only, status honest", () => {
  expect(ARENA_CANDIDATE_STATUS.liveChatVerified).toBe(false)
  expect(ARENA_CANDIDATE_STATUS.livePluginProof)
    .toBe("pending-owner-sign-in")
  expect(ARENA_CANDIDATE_DRIVER.chatMapped).toBe(false)
  expect(ARENA_CANDIDATE_DRIVER.liveChatVerified).toBe(false)
  expect(siteById("arena").selectors).toEqual({})
  const serialized = JSON.stringify(ARENA_CANDIDATE_MAP)
  expect(serialized).not.toContain("querySelector")
  expect(serialized).not.toMatch(/#[a-zA-Z][\w-]*\s*[,{]/)
  for (const slot of ARENA_CANDIDATE_MAP.locators)
    expect(["role", "text"]).toContain(slot.kind)
  const report = mappingReport(siteById("arena"), {})
  expect(report.chatReady).toBe(false)
  expect(report.liveChatVerified).toBe(false)
  expect(report.candidateDriver.status).toBe("candidate-structural")
})

test("candidate sections: text/code only, others explicit-only", () => {
  expect(Object.keys(ARENA_CANDIDATE_SECTIONS).sort())
    .toEqual(["code", "text"])
  const switcher = createArenaProductionSwitcher({
    driver: { observe: async () => ({}),
      activateSection: async () => {} },
    sections: ARENA_CANDIDATE_SECTIONS })
  expect(switcher.isMapped("text")).toBe(true)
  expect(switcher.isMapped("code")).toBe(true)
  for (const section of ["search", "image", "video", "auto"])
    expect(switcher.isMapped(section)).toBe(false)
})

test("canonical label strips inconsistent vendor prefixes", () => {
  expect(canonicalArenaModelLabel("Anthropic claude-fixture-1"))
    .toBe("claude-fixture-1")
  expect(canonicalArenaModelLabel("claude-fixture-1"))
    .toBe("claude-fixture-1")
  expect(canonicalArenaModelLabel("Max Router")).toBe("Max Router")
  expect(arenaLabelMatches("OpenAI gpt-fixture-code-1",
    "gpt-fixture-code-1")).toBe(true)
  expect(arenaLabelMatches("Max Router", "Max Router")).toBe(true)
  expect(arenaLabelMatches("minimax-fixture-2", "Max Router"))
    .toBe(false)
  // Exactness: a single word never prefix/suffix-matches a different
  // model ("Max" is not "Max Router", a vendor word is not its row,
  // "Router" alone is not the router label).
  expect(arenaLabelMatches("Max Router", "Max")).toBe(false)
  expect(arenaLabelMatches("Max Router", "Router")).toBe(false)
  expect(arenaLabelMatches("Anthropic claude-fixture-1", "Anthropic"))
    .toBe(false)
  expect(arenaLabelMatches("Anthropic claude-fixture-10",
    "claude-fixture-1")).toBe(false)
  expect(arenaLabelMatches("MaxRouter", "Max Router")).toBe(false)
})

test("harness gate: candidate Arena may attempt discovery, mappingReady stays false", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-candidate-"))
  const previous = [process.env.MAXROUTER_CONFIG_DIR,
    process.env.MULTIVERSE_CONFIG_DIR]
  process.env.MAXROUTER_CONFIG_DIR = root
  delete process.env.MULTIVERSE_CONFIG_DIR
  // Candidate-driver mapping honesty is isolated-profile
  // behaviour; existing-browser is the default, so opt in.
  await writeFile(join(root, "browser.json"), JSON.stringify({
    sites: { arena: { existingBrowser: false } } }))
  const profile = "11111111-1111-4111-8111-111111111111"
  let calls = 0
  const harness = new BrowserHarness({
    connections: { arena: profile },
    runtimeFactory: () => ({
      models: async () => { calls++; throw new Error("BROWSER_NOT_READY") },
      dispose: async () => {}
    })
  })
  try {
    const arena = harness.listSites().find((site) => site.id === "arena")
    expect(arena.mappingReady).toBe(false)
    expect(arena.candidateDriver).toBe("candidate-structural")
    expect(arena.liveChatVerified).toBe(false)
    expect(arena.readiness.map.state).toBe("candidate")
    // Gate allows the attempt; runtime structural validation decides
    // (here the double refuses) — never BROWSER_MAPPING_REQUIRED.
    await expect(harness.models({ site: "arena" }))
      .rejects.toThrow("BROWSER_NOT_READY")
    expect(calls).toBe(1)
  } finally {
    await harness.dispose()
    ;[process.env.MAXROUTER_CONFIG_DIR,
      process.env.MULTIVERSE_CONFIG_DIR] = previous
    if (previous[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    if (previous[1] === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    await rm(root, { recursive: true, force: true })
  }
})

test("mapping report inventory agrees with candidate driver, never overclaims", () => {
  const report = mappingReport(siteById("arena"), {})
  // One report, one story: candidate structural driver, no CSS map,
  // no guest eligibility, no live verification.
  expect(report.chatReady).toBe(false)
  expect(report.pickerReady).toBe(false)
  expect(report.guestEligible).toBe(false)
  expect(report.auth.guestChat).toBe("signed-in-candidate-structural")
  expect(report.picker.mechanism).toContain("candidate structural picker")
  expect(report.picker.mechanism).toContain("live plugin proof pending")
  expect(report.picker.mechanism)
    .not.toContain("no DOM selector/role/attribute evidence")
  expect(report.picker.search).toContain("No models found")
  const inventory = JSON.stringify(report)
  expect(inventory).not.toContain("anonymous-menus-only")
  expect(inventory).not.toContain("signed-in surface unobserved")
  expect(inventory).not.toContain("no signed-in chat lifecycle mapped")
  expect(report.enablingEvidence.join(" "))
    .toContain("live plugin proof per exact identity")
  expect(report.driverEdges.join(" ")).toContain("Max Router")
  const google = manualGoogleEvidence("arena")
  expect(google.scope).toContain("does not transfer")
  expect(google.unobserved.join(" ")).toContain("isolated owner profile")
  // Doctor readiness for the candidate map must not say "map is ready".
  const readiness = modelReadiness({ site: "arena",
    mapping: { ...report, error: null } })
  expect(readiness.map.state).toBe("candidate")
  expect(readiness.toolCall.advertised).toBe(false)
  expect(readiness.toolCall.detail).toContain("candidate structural driver")
  expect(readiness.toolCall.detail).not.toContain("map is ready")
})
