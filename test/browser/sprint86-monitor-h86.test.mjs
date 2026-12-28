import { test, expect } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { collectBugBundle } from "../../src/browser/bug-bundle.mjs"
import {
  appendBugEvent, appendBugRecord, classifyBugError, readBugEvents,
  sanitizeBugEvent, siteVerdictOf, BUG_INNER_STAGES
} from "../../src/browser/bug-monitor.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"

// Sprint86 monitor H86 batch (cycle 86 hunter): H86-7 bounded
// secret/PII carriers, C1 bundle/report doctor why lost, C2
// taxonomy drops producer stages, C4 dedupe merges diagnoses.

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-h86-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("H86-7 secret/PII carriers have no field into event or bundle", async () => {
  const secretCode = "BROWSER_ACCESS_TOKEN_ABCDEFGHIJKLMNOPQRST"
  const event = sanitizeBugEvent({
    site: "duckai", operation: "chat",
    stage: "alice-smith-123-main-street", outcome: "failed",
    error: Object.assign(new Error(secretCode), {
      code: secretCode, validationField: "aliceSmithHomeAddress" }),
    retry: { dispatched: false },
    detail: { detailRule: "alice-smith-home" }
  })
  expect(event.stage).toBe("unknown")
  expect(event.error.code).toBe("BROWSER_OPERATION_FAILED")
  expect(event.error.validationField).toBe("unknown-field")
  expect(event.detail.detailRule).toBeUndefined()
  expect(JSON.stringify(event)).not.toContain("alice")
  expect(JSON.stringify(event)).not.toContain("ABCDEFGHIJKLMNOPQRST")
  // Round-trip: read-back exact-form retention keeps the event.
  expect(sanitizeBugEvent(event)).toEqual(event)
  await withRoot(async (root) => {
    await appendBugEvent({
      site: "duckai", operation: "chat",
      stage: "alice-smith-123-main-street", outcome: "failed",
      error: Object.assign(new Error(secretCode), {
        code: secretCode, validationField: "aliceSmithHomeAddress" }),
      retry: { dispatched: false },
      detail: { detailRule: "alice-smith-home" }
    }, { root })
    const bundle = await collectBugBundle({ root,
      doctor: async () => ({ ok: true, checks: [], sites: [],
        profileRoot: { state: "current", rootKind: "current" } }) })
    expect(bundle.monitor.events).toHaveLength(1)
    expect(JSON.stringify(bundle)).not.toContain("alice")
    expect(JSON.stringify(bundle)).not.toContain("ABCDEFGHIJKLMNOPQRST")
    expect(bundle.report).not.toContain("alice")
  })
  // Real vocabulary still records exactly.
  const real = sanitizeBugEvent({
    site: "duckai", operation: "connect", stage: "cookie-validate",
    outcome: "failed",
    error: Object.assign(new Error("COOKIE_IMPORT_INVALID"), {
      code: "COOKIE_IMPORT_INVALID", validationField: "clientVersion" }),
    retry: { dispatched: false },
    detail: { detailRule: "empty-paste" } })
  expect(real.stage).toBe("cookie-validate")
  expect(real.error.code).toBe("COOKIE_IMPORT_INVALID")
  expect(real.error.validationField).toBe("clientVersion")
  expect(real.detail.detailRule).toBe("empty-paste")
})

test("C1 bundle/report keep doctor why/where/next from detail-only checks", async () => {
  await withRoot(async (root) => {
    const bundle = await collectBugBundle({ root,
      doctor: async () => ({
        ok: false,
        checks: [
          { id: "config", ok: false,
            detail: "BROWSER_CONFIG_INVALID_JSON: invalid browser.json; see docs/BROWSER-MAPPING.md" },
          { id: "existing-browser-bridge", ok: false,
            detail: "EXISTING_BROWSER_NOT_CONNECTED at inner stage bridge-auth: extension bridge not reachable; run existing-browser setup, restart browser, then run doctor again; nothing was sent" },
          { id: "browser-msedge", ok: false,
            detail: "Site(s) duckai explicitly use channel msedge, but Microsoft Edge was not found; install Edge or change channel, then run doctor again" },
          { id: "duckai", ok: false,
            detail: "leak SECRET_COOKIE_TOKEN person@example.com /home/someone/browser.json" }
        ],
        existingBrowserBridge: { reachable: false,
          code: "EXISTING_BROWSER_NOT_CONNECTED",
          innerStage: "bridge-auth", siteIds: ["duckai", "bogus"] },
        sites: [],
        profileRoot: { state: "current", rootKind: "current" } }) })
    const byId = Object.fromEntries(
      bundle.doctor.checks.map((check) => [check.id, check]))
    expect(byId.config.code).toBe("BROWSER_CONFIG_INVALID_JSON")
    expect(byId.config.why).toContain("invalid browser.json")
    expect(byId.config.why).not.toContain("docs/")
    expect(byId["existing-browser-bridge"].code)
      .toBe("EXISTING_BROWSER_NOT_CONNECTED")
    expect(byId["existing-browser-bridge"].innerStage).toBe("bridge-auth")
    expect(byId["existing-browser-bridge"].nextStep)
      .toContain("run doctor again")
    expect(byId["browser-msedge"].why).toContain("Microsoft Edge was not found")
    expect(byId["browser-msedge"].nextStep).toContain("install Edge")
    // Arbitrary detail text never crosses.
    expect(byId.duckai.why).toBeUndefined()
    expect(JSON.stringify(bundle)).not.toContain("SECRET_COOKIE")
    expect(JSON.stringify(bundle)).not.toContain("person@example.com")
    expect(bundle.doctor.existingBrowserBridge).toEqual({
      reachable: false, code: "EXISTING_BROWSER_NOT_CONNECTED",
      innerStage: "bridge-auth", siteIds: ["duckai"] })
    expect(bundle.report).toContain("Doctor checks (failed):")
    expect(bundle.report).toContain("code=BROWSER_CONFIG_INVALID_JSON")
    expect(bundle.report).toContain("innerStage=bridge-auth")
    expect(bundle.report).toContain("Microsoft Edge was not found")
  })
})

test("C2 producer inner stages survive with precise verdict", () => {
  const stages = ["checkpoint-capacity-prune", "compaction-record-validate",
    "compaction-plan-recent-tail", "model-test-auth-verify",
    "model-test-claim-persist", "archive-validate",
    "ownership-proof-contents", "arena-preflight-section",
    "checkpoint-selection", "config-migration", "marker-read",
    "marker-unlink"]
  for (const innerStage of stages) {
    expect(BUG_INNER_STAGES).toContain(innerStage)
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(new Error("BROWSER_CHECKPOINT_CAPACITY"),
        { code: "BROWSER_CHECKPOINT_CAPACITY", innerStage }),
      retry: { dispatched: false } })
    expect(event.detail.innerStage).toBe(innerStage)
    expect(event.detail.evidence.present).toContain("inner-stage")
  }
  const verdict = siteVerdictOf([sanitizeBugEvent({
    site: "arena", operation: "chat", stage: "chat-turn",
    outcome: "failed",
    error: Object.assign(new Error("BROWSER_CHECKPOINT_CAPACITY"),
      { code: "BROWSER_CHECKPOINT_CAPACITY",
        innerStage: "checkpoint-capacity-prune" }),
    retry: { dispatched: false } })], "arena")
  expect(verdict.lastFailure.innerStage).toBe("checkpoint-capacity-prune")
  const line = formatBugReport({ version: "0.8",
    totals: { events: 1, failures: 1, successes: 0 },
    verdicts: { arena: verdict } })
  expect(line).toContain("innerStage=checkpoint-capacity-prune")
  // Marker code classifies precisely, detail.code-only included.
  expect(classifyBugError(Object.assign(
    new Error("MAPPING_PROFILE_MARKER_CLEAR_FAILED: marker"),
    { code: "MAPPING_PROFILE_MARKER_CLEAR_FAILED" })).code)
    .toBe("MAPPING_PROFILE_MARKER_CLEAR_FAILED")
  const detailOnly = sanitizeBugEvent({
    site: "duckai", operation: "connect", stage: "connect-open",
    outcome: "succeeded",
    detail: { code: "MAPPING_PROFILE_MARKER_CLEAR_FAILED",
      innerStage: "marker-unlink" } })
  expect(detailOnly.outcome).toBe("failed")
  expect(detailOnly.error.code).toBe("MAPPING_PROFILE_MARKER_CLEAR_FAILED")
  expect(detailOnly.detail.innerStage).toBe("marker-unlink")
  expect(detailOnly.detail.nextAction)
    .toBe("forget-mapping-profile-and-reconnect")
})

test("C4 dedupe never merges distinct diagnoses, true repeats merge", async () => {
  await withRoot(async (root) => {
    const record = (over) => ({
      step: "section-switch", outcome: "failed",
      code: "BROWSER_ARENA_SECTION_UNKNOWN", modelLabel: "Model A",
      counts: { failures: 1 }, ...over })
    const first = record({
      provider: "Provider One", auth: "guest", modelMode: "chat",
      guard: { reason: "prose-action-claim", action: "stop" },
      windowState: "not-opened", profileState: "preserved",
      severity: "info", detailRule: "empty-paste",
      arenaCounts: { menuCount: 1 } })
    await appendBugRecord("arena", first, { root })
    await appendBugRecord("arena", record({
      provider: "Provider Two", auth: "signed-in", modelMode: "agent",
      guard: { reason: "marker-drift", action: "repair" },
      windowState: "open-preserved", profileState: "removed",
      severity: "error", detailRule: "wrong-site",
      arenaCounts: { menuCount: 99 } }), { root })
    let read = await readBugEvents({ root })
    expect(read.events).toHaveLength(2)
    expect(read.events[0].model.provider).toBe("Provider One")
    expect(read.events[0].detail.guard.reason).toBe("prose-action-claim")
    expect(read.events[1].model.provider).toBe("Provider Two")
    expect(read.events[1].detail.severity).toBe("error")
    // Exact repeat of the first diagnosis still dedupes.
    await appendBugRecord("arena", first, { root })
    read = await readBugEvents({ root })
    expect(read.events).toHaveLength(2)
    const merged = read.events.find(
      (event) => event.model.provider === "Provider One")
    expect(merged.detail.repeatCount).toBe(2)
  })
})
