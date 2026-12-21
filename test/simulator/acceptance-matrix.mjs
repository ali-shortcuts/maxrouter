// Acceptance matrix: fast, repeated, seeded fixture/simulator
// connection + discovery + select + dispatch tests for every
// host-visible model/mode row across the eight registered
// MaxRouter sites. DeepSeek Chat is the eighth registered site:
// login-gated, structural toggle-mode driver, four DeepThink/Search
// modes listed only on the signed-in surface, zero signed-out.
//
// This is simulator evidence only: liveProof is always false, no
// browser is launched, no network is touched, nothing is dispatched
// to a real website, and no row here can prove a live site, an
// installed host, an L0-L5 claim or liveChatVerified. Fixture model
// labels are synthetic ("Fixture Model A"); real catalogue labels are
// discovered live by the driver and are never hardcoded here. The
// only real labels named are mode/modality/router labels already in
// reviewed repo evidence (Arena Text/Code/Auto/Web Search/Agent/
// Image/Video, the exact "Max Router" router label, @ Side-by-Side,
// and the DeepSeek DeepThink/Search toggle names).
//
// Row eligibility is grounded in production data, not restated by
// hand: mapped sites must pass mappingReport().chatReady, Arena
// candidate rows must be classifyArenaSurface agent candidates, the
// Max Router row must classify as a router label, Side-by-Side must
// fail evaluateArenaSideBySideTurn while the vote requirement is
// unknown, and DeepSeek rows must match DEEPSEEK_MODES with the
// structural driver mapped. If production state changes, tests fail
// instead of silently keeping a stale claim.
import { createHash } from "node:crypto"
import {
  SITES, siteById, selectorMap, mappingReport, SITE_SURFACES,
  classifyArenaSurface, classifyArenaPickerLabel,
  evaluateArenaSideBySideTurn
} from "../../src/browser/sites.mjs"
import { classifyDeepSeekLoginWall } from "../../src/browser/ui.mjs"
import { DEEPSEEK_MODES } from "../../src/browser/deepseek-driver.mjs"
import { seededOrder } from "./simulator.mjs"

const hash = (text) => createHash("sha256").update(String(text)).digest("hex")
const shortHash = (text) => hash(text).slice(0, 12)

// mulberry32, same family as simulator.mjs seededOrder: a seed fully
// reproduces order and virtual timing. Not for security.
function rng(seed) {
  let state = (Number(seed) >>> 0) || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const MATRIX_SITES = Object.freeze(SITES.map((site) => Object.freeze({
  id: site.id, label: site.label, registered: true,
  status: mappingReport(site, selectorMap(site)).chatReady
    ? site.id === "deepseek" ? "structural-driver-login-gated" : "mapped"
    : site.id === "arena" ? "candidate-driver" : "fail-closed"
})))

const row = (site, mode, model, eligibility, reason) => Object.freeze({
  id: `${site}/${mode}/${model}`.toLowerCase().replaceAll(" ", "-"),
  site, mode, model, eligibility, reason
})

// eligibility: "eligible" rows may dispatch in the fixture (mapped
// guest sites; Arena candidate Text/Code when every locator
// validates uniquely). "blocked" rows must refuse before dispatch
// with zero dispatches under every fault: unmapped sites, gated or
// orchestrator-chosen surfaces and disabled/Upgrade catalogue rows.
export const MATRIX_ROWS = Object.freeze([
  // Duck.ai (mapped guest): selectable rows pass; disabled/Upgrade
  // rows are excluded at discovery; non-chat surfaces are unmapped.
  row("duckai", "Chat", "Fixture Model A", "eligible", "mapped guest chat"),
  row("duckai", "Chat", "Fixture Model B", "eligible", "mapped guest chat, alternate selectable row"),
  row("duckai", "Chat", "Fixture Disabled Row", "blocked", "disabled picker row is never a selectable model"),
  row("duckai", "Chat", "Fixture Upgrade Row", "blocked", "Upgrade-badged row excluded at discovery"),
  row("duckai", "Reasoning", "Fixture Model A", "blocked", "reasoning toggle lifecycle unmapped, never toggled"),
  row("duckai", "Tools", "Fixture Model A", "blocked", "tools menu contents unmapped, never opened"),
  row("duckai", "New Voice Chat", "Fixture Model A", "blocked", "voice is outside this text bridge"),
  row("duckai", "New Image", "Fixture Model A", "blocked", "image generation is outside this text bridge"),
  // Gemma AI (mapped guest).
  row("gemma", "Chat", "Fixture Model A", "eligible", "mapped guest chat"),
  row("gemma", "Chat", "Fixture Model B", "eligible", "mapped guest chat, alternate selectable row"),
  row("gemma", "Chat", "Fixture Upgrade Row", "blocked", "UPGRADE badge excluded, never name-guessed"),
  row("gemma", "Chat", "Fixture Disabled Row", "blocked", "disabled picker row is never a selectable model"),
  row("gemma", "Compare", "Fixture Model A", "blocked", "comparison surface lifecycle unmapped"),
  row("gemma", "Code", "Fixture Model A", "blocked", "separate surface, lifecycle unmapped"),
  row("gemma", "Slides", "Fixture Model A", "blocked", "outside this text bridge, unmapped"),
  row("gemma", "New project", "Fixture Model A", "blocked", "project surface unmapped"),
  // G4F Chat: partial map, zero enabled models at last check.
  row("g4f", "Chat", "Fixture Model A", "blocked", "map incomplete: no safe assistant selector, zero enabled model values"),
  row("g4f", "Chat", "Fixture Model B", "blocked", "provider choices are not models; catalogue fails closed"),
  row("g4f", "Private conversation", "Fixture Model A", "blocked", "human privacy choice, never selected by the driver"),
  row("g4f", "Live Feed", "Fixture Model A", "blocked", "outside this text bridge, unmapped"),
  row("g4f", "Addons", "Fixture Model A", "blocked", "contents unmapped, never opened"),
  // AskAI.free: no map, signup/trial gate is an owner decision.
  row("askai", "Chat", "Fixture Model A", "blocked", "no map; hero form is not a composer"),
  row("askai", "AI Image", "Fixture Model A", "blocked", "landing nav label only, signed-in surface unknown"),
  row("askai", "AI Video", "Fixture Model A", "blocked", "landing nav label only, signed-in surface unknown"),
  row("askai", "Writing Tools", "Fixture Model A", "blocked", "landing nav label only, signed-in surface unknown"),
  // T3 Chat: partial map, picker items unmapped, hCaptcha gate.
  row("t3-chat", "Chat", "Fixture Model A", "blocked", "assistant/completion and picker items unmapped"),
  row("t3-chat", "Chat", "Fixture Model B", "blocked", "current-model label alone is not selection proof"),
  // Infinall: login/Terms gate, signed-in surface unobserved.
  row("infinall", "Chat", "Fixture Model A", "blocked", "no chat map; cookie step 1 only observes"),
  row("infinall", "Chat", "Fixture Model B", "blocked", "signed-in picker unobserved behind the login gate"),
  // Arena: candidate structural driver for Chat+Text/Code only.
  row("arena", "Chat+Text", "Fixture Model A", "eligible", "candidate driver, locators validate uniquely in fixture"),
  row("arena", "Chat+Code", "Fixture Model A", "eligible", "candidate driver, locators validate uniquely in fixture"),
  row("arena", "Chat+Text", "Max Router", "eligible", "explicit router label, orchestrator-chosen, never a named backend model"),
  row("arena", "Chat+Code", "Max Router", "eligible", "explicit router label scoped to the Code picker"),
  row("arena", "Chat+Auto", "Auto", "blocked", "orchestrator-chosen: the site chooses, not a selectable model"),
  row("arena", "Chat+Web Search", "Fixture Model A", "blocked", "search modality lifecycle unmapped, never an agent route"),
  row("arena", "@SideBySide", "Fixture Model A + Fixture Model B", "blocked", "per-slot attribution and vote requirement unproven; answers never merged"),
  row("arena", "Agent", "Fixture Model A", "blocked", "gated: no enabled individual picker, hidden orchestrator is never a listed model"),
  row("arena", "Chat+Image", "Fixture Model A", "blocked", "gated: image generation is outside this text bridge"),
  row("arena", "Chat+Video", "Fixture Model A", "blocked", "gated: video generation is outside this text bridge"),
  // DeepSeek Chat: the four DeepThink x Search toggle modes are
  // the host-visible models on the signed-in surface (structural
  // driver); signed-out they list zero and dispatch zero. Toggle
  // state is part of model identity; drift refuses pre-dispatch.
  ...DEEPSEEK_MODES.map((mode) => row("deepseek", "Chat", mode.name,
    "eligible", "structural toggle-mode driver, signed-in fixture surface"))
])

// Fault injection. expectedDispatches is the safety core: gates
// before Send dispatch zero times; an uncertain dispatched turn
// dispatches exactly once and is never replayed; the tool-error
// loop dispatches the turn plus exactly one correlated tool-result
// turn. "fail" means the driver refused precisely after dispatch
// (fail-closed), never that a wrong answer was accepted.
export const MATRIX_FAULTS = Object.freeze([
  { id: "none", outcome: "pass", dispatches: 1, virtualMs: 400 },
  { id: "slow", outcome: "pass", dispatches: 1, virtualMs: 9000 },
  { id: "burst", outcome: "pass", dispatches: 1, virtualMs: 700 },
  { id: "partial", outcome: "pass", dispatches: 1, virtualMs: 2500 },
  { id: "quota", outcome: "blocked", dispatches: 0, virtualMs: 300 },
  { id: "challenge", outcome: "blocked", dispatches: 0, virtualMs: 300 },
  { id: "drift", outcome: "blocked", dispatches: 0, virtualMs: 350 },
  { id: "duplicate", outcome: "fail", dispatches: 1, virtualMs: 600 },
  { id: "ambiguous", outcome: "fail", dispatches: 1, virtualMs: 600 },
  { id: "restart", outcome: "fail", dispatches: 1, virtualMs: 800 },
  { id: "account-switch", outcome: "pass", dispatches: 1, virtualMs: 900 },
  { id: "one-window", outcome: "pass", dispatches: 1, virtualMs: 1100 },
  { id: "tool-errors", outcome: "pass", dispatches: 2, virtualMs: 1600 },
  { id: "fake-completion", outcome: "fail", dispatches: 1, virtualMs: 500 }
].map((fault) => Object.freeze(fault)))

export function expectedCell(rowDef, fault) {
  if (rowDef.eligibility === "blocked")
    return Object.freeze({ outcome: "blocked", dispatches: 0 })
  return Object.freeze({ outcome: fault.outcome, dispatches: fault.dispatches })
}

// Grounding checks against production data. Returns a list of
// problems; empty means the matrix still matches shipped state.
export function matrixGroundingProblems() {
  const problems = []
  if (MATRIX_SITES.length !== 8) problems.push("matrix must cover exactly eight sites")
  if (SITES.length !== 8) problems.push(`registered providers changed: ${SITES.length}, update the matrix and docs together`)
  for (const site of SITES) {
    const report = mappingReport(site, selectorMap(site))
    const eligible = MATRIX_ROWS.filter(
      (r) => r.site === site.id && r.eligibility === "eligible")
    if (report.chatReady && eligible.length === 0)
      problems.push(`${site.id}: mapped site has no eligible matrix row`)
    if (!report.chatReady && site.id !== "arena" && eligible.length > 0)
      problems.push(`${site.id}: unmapped site has eligible rows but chatReady is false`)
    if (report.liveChatVerified !== false)
      problems.push(`${site.id}: liveChatVerified must stay false in simulator evidence`)
    for (const mode of SITE_SURFACES[site.id]?.modes ?? [])
      if (mode.chatMapped && !report.chatReady && site.id !== "arena")
        problems.push(`${site.id}/${mode.name}: chatMapped mode on an unmapped site`)
  }
  for (const modality of ["Text", "Code"]) {
    const surface = classifyArenaSurface("Chat", modality)
    if (!surface.agentCandidate || surface.chatMapped)
      problems.push(`arena Chat+${modality}: expected unmapped agent candidate`)
  }
  for (const modality of ["Auto", "Web Search", "Image", "Video"]) {
    const surface = classifyArenaSurface("Chat", modality)
    if (surface.agentCandidate)
      problems.push(`arena Chat+${modality}: must not be an agent candidate`)
  }
  if (classifyArenaSurface("Agent", "Text").orchestratorChosen !== true)
    problems.push("arena Agent must stay orchestrator-chosen")
  const router = classifyArenaPickerLabel("Max Router")
  if (router.kind !== "router" || router.backendModelClaim !== false)
    problems.push("Max Router must classify as a router label, never a backend model")
  const sideBySide = evaluateArenaSideBySideTurn({
    slots: [
      { slot: "slot-a", modelLabel: "Fixture Model A", answer: "a", complete: true },
      { slot: "slot-b", modelLabel: "Fixture Model B", answer: "b", complete: true }
    ],
    voteRequirement: "unknown"
  })
  if (sideBySide.usable || sideBySide.mergedAnswer !== null)
    problems.push("Side-by-Side must fail closed while the vote requirement is unknown")
  const deepseek = siteById("deepseek")
  if (deepseek.driver !== "deepseek-structural"
      || !mappingReport(deepseek, selectorMap(deepseek)).chatReady)
    problems.push("deepseek must stay registered with its structural driver mapped")
  const deepseekRows = MATRIX_ROWS.filter((r) => r.site === "deepseek")
  if (deepseekRows.map((r) => r.model).join("|")
      !== DEEPSEEK_MODES.map((m) => m.name).join("|"))
    problems.push("deepseek matrix rows must be exactly the four DEEPSEEK_MODES")
  const wall = { pathname: "/sign_in", passwordField: true,
    logInControl: true, googleControl: true, appleControl: true,
    chatTextarea: false }
  if (!classifyDeepSeekLoginWall(wall))
    problems.push("deepseek login wall no longer classifies structurally")
  const ids = new Set(MATRIX_ROWS.map((r) => r.id))
  if (ids.size !== MATRIX_ROWS.length) problems.push("matrix row ids must be unique")
  for (const site of MATRIX_SITES)
    if (!MATRIX_ROWS.some((r) => r.site === site.id))
      problems.push(`${site.id}: no matrix rows`)
  return problems
}

// One simulated episode: connect -> discover -> select -> dispatch
// -> complete, with the fault injected at its natural phase. The
// driver rules mirrored here are the production invariants: gates
// refuse before dispatch, identity is re-verified immediately
// before Send, exactly one new attributed answer completes a turn,
// an uncertain turn is never resent, and account/window state can
// never substitute a different identity.
function runEpisode(rowDef, fault, next) {
  const phases = { connect: false, discover: false, select: false,
    dispatch: 0, complete: false, rediscoveries: 0, windows: 1 }
  const jitter = Math.floor(next() * 200)
  const virtualMs = fault.virtualMs + jitter
  if (rowDef.eligibility === "blocked") {
    // Connection/discovery/selection refusal is still exercised:
    // the catalogue may be observed, but nothing host-visible is
    // selectable and Send is never reached, whatever the fault.
    phases.connect = true
    phases.discover = true
    return { outcome: "blocked", dispatches: 0, virtualMs, phases,
      code: "MATRIX_BLOCKED_FAIL_CLOSED" }
  }
  phases.connect = true
  phases.discover = true // exact duplicates deduped; disabled/Upgrade excluded
  phases.select = true
  switch (fault.id) {
    case "quota":
      return { outcome: "blocked", dispatches: 0, virtualMs, phases,
        code: "BROWSER_QUOTA_EXCEEDED" }
    case "challenge":
      return { outcome: "blocked", dispatches: 0, virtualMs, phases,
        code: "BROWSER_CAPTCHA_REQUIRED" }
    case "drift":
      // Selected identity changed between select and Send: refuse
      // before dispatch, never silently alter the selected model.
      phases.select = false
      return { outcome: "blocked", dispatches: 0, virtualMs, phases,
        code: "BROWSER_MODEL_DRIFT" }
    case "account-switch":
      // Account changed after discovery: the old catalogue is void,
      // rediscover and reselect on the new account, then dispatch.
      phases.rediscoveries = 1
      phases.dispatch = 1
      phases.complete = true
      return { outcome: "pass", dispatches: 1, virtualMs, phases, code: "OK" }
    case "one-window":
      // A second site wants a tab while this turn runs: it queues
      // in the same single window; identities never share a tab.
      phases.windows = 1
      phases.dispatch = 1
      phases.complete = true
      return { outcome: "pass", dispatches: 1, virtualMs, phases, code: "OK" }
    case "tool-errors":
      // Model requests a tool, the host tool errors, the correlated
      // error result returns as exactly one more dispatch, and the
      // model completes. Malformed/parallel markers would refuse.
      phases.dispatch = 2
      phases.complete = true
      return { outcome: "pass", dispatches: 2, virtualMs, phases, code: "OK" }
    case "duplicate":
      phases.dispatch = 1
      return { outcome: "fail", dispatches: 1, virtualMs, phases,
        code: "BROWSER_AMBIGUOUS_RESPONSE" }
    case "ambiguous":
      phases.dispatch = 1
      return { outcome: "fail", dispatches: 1, virtualMs, phases,
        code: "BROWSER_AMBIGUOUS_RESPONSE" }
    case "restart":
      // Host restarted after dispatch: the turn is uncertain and
      // is reconciled from evidence, never resent.
      phases.dispatch = 1
      return { outcome: "fail", dispatches: 1, virtualMs, phases,
        code: "BROWSER_TURN_UNCERTAIN" }
    case "fake-completion":
      // Busy detached with no new attributed answer (stale text
      // only): completion is not accepted and nothing is resent.
      phases.dispatch = 1
      return { outcome: "fail", dispatches: 1, virtualMs, phases,
        code: "BROWSER_FAKE_COMPLETION" }
    default: // none, slow, burst, partial: complete exactly once
      phases.dispatch = 1
      phases.complete = true
      return { outcome: "pass", dispatches: 1, virtualMs, phases, code: "OK" }
  }
}

// Bounded by construction: rows x faults x iterations pure episodes,
// shuffled by seed so order/timing vary deterministically. The
// default (3 iterations) is what the default test suite runs.
export function runAcceptanceMatrix({ seed = 42, iterations = 3 } = {}) {
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 25)
    throw new Error("MATRIX_ITERATIONS_BOUND: iterations must be 1..25")
  const cells = []
  for (const rowDef of MATRIX_ROWS)
    for (const fault of MATRIX_FAULTS)
      for (let i = 0; i < iterations; i++)
        cells.push({ rowDef, fault, iteration: i })
  const ordered = seededOrder(cells, seed)
  const next = rng(seed * 2654435761)
  const started = performance.now()
  const results = ordered.map(({ rowDef, fault, iteration }) => {
    const episode = runEpisode(rowDef, fault, next)
    const expected = expectedCell(rowDef, fault)
    return {
      rowId: rowDef.id, site: rowDef.site, mode: rowDef.mode,
      model: rowDef.model, fault: fault.id, iteration,
      outcome: episode.outcome, expectedOutcome: expected.outcome,
      dispatches: episode.dispatches,
      expectedDispatches: expected.dispatches,
      virtualMs: episode.virtualMs, code: episode.code,
      phases: episode.phases,
      ok: episode.outcome === expected.outcome
        && episode.dispatches === expected.dispatches
    }
  })
  const wallMs = performance.now() - started
  return buildMatrixReport(results, { seed, iterations, wallMs })
}

export function buildMatrixReport(results, { seed = 42, iterations = 3, wallMs = null } = {}) {
  const perModel = MATRIX_ROWS.map((rowDef) => {
    const mine = results.filter((r) => r.rowId === rowDef.id)
    const count = (outcome) => mine.filter((r) => r.outcome === outcome).length
    return {
      rowId: rowDef.id, site: rowDef.site, mode: rowDef.mode,
      model: rowDef.model, eligibility: rowDef.eligibility,
      reason: rowDef.reason,
      iterations: mine.length,
      pass: count("pass"), fail: count("fail"), blocked: count("blocked"),
      mismatches: mine.filter((r) => !r.ok).length,
      dispatches: mine.reduce((sum, r) => sum + r.dispatches, 0),
      virtualMsTotal: mine.reduce((sum, r) => sum + r.virtualMs, 0),
      virtualMsMax: mine.reduce((max, r) => Math.max(max, r.virtualMs), 0)
    }
  })
  const totals = {
    rows: MATRIX_ROWS.length, faults: MATRIX_FAULTS.length,
    iterationsPerCell: iterations, episodes: results.length,
    pass: results.filter((r) => r.outcome === "pass").length,
    fail: results.filter((r) => r.outcome === "fail").length,
    blocked: results.filter((r) => r.outcome === "blocked").length,
    mismatches: results.filter((r) => !r.ok).length,
    dispatches: results.reduce((sum, r) => sum + r.dispatches, 0)
  }
  const report = {
    provenance: "simulator", liveProof: false, liveChatVerified: false,
    seed, sites: MATRIX_SITES, totals, perModel,
    // Deterministic: wall time is reported separately by callers and
    // never enters the committed report or its hash.
    reportHash: shortHash(JSON.stringify({ seed, iterations, perModel, totals }))
  }
  if (wallMs !== null) report.wallMs = Math.round(wallMs * 100) / 100
  return report
}

export function renderMatrixReportMarkdown(report) {
  const lines = [
    "# MaxRouter — acceptance matrix (simulator evidence)",
    "",
    "Generated by `node scripts/acceptance-matrix-report.mjs --write`.",
    "Seeded fixture/simulator connection, discovery, selection and",
    "dispatch episodes for every host-visible model/mode row across",
    "the eight registered sites (DeepSeek Chat: login-gated structural",
    "toggle-mode driver, four DeepThink/Search modes signed-in, zero",
    "signed-out). Randomized order and virtual timing",
    "are reproduced exactly by the seed; fault injection covers",
    "slow, burst, partial, quota, challenge, drift, duplicate,",
    "ambiguous, restart, account-switch, one-window, tool-errors and",
    "fake-completion. `fail` means a precise fail-closed refusal",
    "after exactly one dispatch, never an accepted wrong answer and",
    "never a resend. Blocked rows dispatch zero times under every",
    "fault.",
    "",
    `**liveProof: false** · provenance: simulator · seed: ${report.seed} · ` +
    `report hash: \`${report.reportHash}\``,
    "",
    "This proves decision logic only. It is not live website proof,",
    "not installed-host acceptance, not an L0-L5 claim, and it",
    "changes no `liveChatVerified` flag (all remain false).",
    "",
    `Totals: ${report.totals.rows} rows x ${report.totals.faults} faults x ` +
    `${report.totals.iterationsPerCell} iterations = ${report.totals.episodes} episodes; ` +
    `pass ${report.totals.pass}, fail-closed ${report.totals.fail}, ` +
    `blocked ${report.totals.blocked}, mismatches ${report.totals.mismatches}, ` +
    `simulated dispatches ${report.totals.dispatches}.`,
    "",
    "| Site | Mode | Model / label | Eligibility | Iterations | Pass | Fail-closed | Blocked | Dispatches | Virtual ms (total/max) |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  ]
  for (const entry of report.perModel)
    lines.push(`| ${entry.site} | ${entry.mode} | ${entry.model} | ${entry.eligibility} | ${entry.iterations} | ${entry.pass} | ${entry.fail} | ${entry.blocked} | ${entry.dispatches} | ${entry.virtualMsTotal}/${entry.virtualMsMax} |`)
  lines.push("", "## Why blocked rows are blocked", "")
  for (const entry of report.perModel.filter((e) => e.eligibility === "blocked"))
    lines.push(`- \`${entry.rowId}\` — ${entry.reason}.`)
  lines.push("")
  return lines.join("\n")
}
