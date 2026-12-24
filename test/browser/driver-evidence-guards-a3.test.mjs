// Driver-mediums lane A3 regressions: Arena switcher/evidence trust,
// executable-path trust, model-test caller errors, guard repair/restore,
// compaction proof. Pure fixtures only; no website traffic.
import { test, expect } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync,
  rmSync, unlinkSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ArenaSectionSwitcher, arenaSectionIdentity,
  createArenaSwitcherFixtureDom, ARENA_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { verifyArenaCaptureScope, planArenaToolTurnSection }
  from "../../src/browser/arena-evidence.mjs"
import { executablePathIssues } from "../../src/browser/config.mjs"
import { windowsAclProbeFailure, windowsAclProbeSummary } from "../../src/browser/local-text.mjs"
import {
  createClaim, applyTierResult, runModelTestTier, effectiveLevel,
  markerFailedOf
} from "../../src/browser/model-tests.mjs"
import {
  buildGuardRepairPrompt, createAgentGuardState, snapshotGuardState,
  restoreGuardState, detectMarkerDrift
} from "../../src/browser/agent-guards.mjs"
import { TOOL_CALL_CLOSE } from "../../src/browser/tool-calls.mjs"
import {
  planCompaction, verifyCompaction, verifyContinuation,
  compactionRecordIntegrity, messageKeysOf
} from "../../src/browser/compaction.mjs"

const FP_A = `arena-account-${"a".repeat(64)}`
const FP_B = `arena-account-${"b".repeat(64)}`
const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))

test("A3-1 abandon ends dispatch eligibility and never launders restored trust", async () => {
  const fixture = createArenaSwitcherFixtureDom()
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: SIGNED_IN })
  await switcher.switchTo("code")
  expect(switcher.dispatchEligible("code")).toBe(true)
  const snapshot = switcher.abandon()
  expect(snapshot.phase).toBe("idle")
  expect(switcher.dispatchEligible("code")).toBe(false)

  // Restored (untrusted) snapshot: abandon must not clear the
  // re-authorization requirement or the account binding.
  const fixture2 = createArenaSwitcherFixtureDom()
  const live = new ArenaSectionSwitcher({
    driver: fixture2.driver, sections: SIGNED_IN })
  await live.switchTo("code")
  const restored = ArenaSectionSwitcher.restore(live.snapshot(), {
    driver: fixture2.driver, sections: SIGNED_IN })
  restored.abandon()
  await expect(restored.switchTo("text")).rejects.toThrow(
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
  await expect(restored.guardDispatch("code")).rejects.toThrow(
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
  expect(fixture2.counters.activations).toEqual(["code"])
})

test("A3-2 side-by-side scopeKey binds the account", () => {
  const slots = [{ slot: "slot-a", label: "model-a" },
    { slot: "slot-b", label: "model-b" }]
  const a = arenaSectionIdentity("side-by-side", {
    slots, accountState: "signed-in", accountFingerprint: FP_A })
  const b = arenaSectionIdentity("side-by-side", {
    slots, accountState: "signed-in", accountFingerprint: FP_B })
  expect(a.scopeKey).not.toBe(b.scopeKey)
  const mentions = [{ label: "model-a" }, { label: "model-b" }]
  const ma = arenaSectionIdentity("side-by-side", {
    mentions, accountState: "signed-in", accountFingerprint: FP_A })
  const mb = arenaSectionIdentity("side-by-side", {
    mentions, accountState: "signed-in", accountFingerprint: FP_B })
  expect(ma.scopeKey).not.toBe(mb.scopeKey)
})

test("A3-3 capture scope fails when the picker filter is unproven", () => {
  for (const filter of [null, undefined]) {
    const verdict = verifyArenaCaptureScope({ view: "text", path: "/text",
      mode: "Chat", modality: "Text", filter, authState: "signed-in" })
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons).toContain("filter-unproven")
  }
  expect(verifyArenaCaptureScope({ view: "text", path: "/text",
    mode: "Chat", modality: "Text", filter: "Text",
    authState: "signed-in" }).ok).toBe(true)
  // A filter claimed on the side-by-side surface is out of scope.
  expect(verifyArenaCaptureScope({ view: "side", path: "/side-by-side",
    mode: "Chat", modality: "Text", filter: "Text",
    authState: "signed-in",
    mentions: ["model-a", "model-b"] }).ok).toBe(false)
})

test("A3-4 tool-turn planner refuses unknown source and null model label", () => {
  const base = { fromSection: "text", toSection: "code",
    modelLabel: "model-a", labelObservedInTarget: true,
    mappedSections: ["text", "code"], toolPhase: "between-tool-turns" }
  expect(planArenaToolTurnSection(base).dispatchAllowed).toBe(true)
  for (const patch of [
    { fromSection: "battle" }, { fromSection: null },
    { fromSection: undefined }, { modelLabel: null },
    { modelLabel: "" }, { modelLabel: undefined },
    { toolPhase: "unknown" }, { toolPhase: undefined },
    { toolPhase: "idle" }
  ]) {
    const plan = planArenaToolTurnSection({ ...base, ...patch })
    expect(plan.dispatchAllowed).toBe(false)
    expect(plan.action).toBe("fail-closed")
  }
})

// Explicit timeout above the 30s ACL probe bound (see config-trust).
test("A3-5 executable trust checks the resolved target parent", { timeout: 45_000 }, () => {
  // The link sits in a trusted directory; only the RESOLVED
  // target's parent is writable by others, so a check of the link's
  // own parent alone would miss the swap risk. "Writable by
  // others" is made real per platform: chmod 0777 on POSIX, and on
  // Windows an actual Everyone-write ACL grant via icacls (SID
  // form, language-independent) -- chmod there changes no ACL, so
  // the old fixture proved nothing on the owner's platform and the
  // POSIX-only check silently returned no issues (PR #108).
  const root = mkdtempSync(join(tmpdir(), "maxrouter-a3-"))
  const trusted = join(root, "trusted")
  const writable = join(root, "writable")
  mkdirSync(trusted); mkdirSync(writable)
  const target = join(writable, "browser")
  writeFileSync(target, "#!/bin/sh\n")
  chmodSync(target, 0o755)
  let link = join(trusted, "browser")
  let junction = null
  try {
    symlinkSync(target, link)
  } catch {
    // File symlinks need a privilege/Developer Mode on Windows;
    // a directory junction is the unprivileged link form and
    // realpath still resolves through it to the writable parent.
    junction = join(root, "trusted-link")
    symlinkSync(writable, junction, "junction")
    link = join(junction, "browser")
  }
  const win32 = process.platform === "win32"
  if (win32) {
    const grant = spawnSync("icacls",
      [writable, "/grant", "*S-1-1-0:(OI)(CI)W"], { encoding: "utf8" })
    if (grant.status !== 0)
      throw new Error(`icacls grant failed: ${grant.stderr || grant.stdout}`)
  } else chmodSync(writable, 0o777)
  try {
    // Name the issue codes and ACL probe failure kind so a Windows
    // failure is diagnosable from the CI log alone.
    const issues = executablePathIssues(link)
    expect(issues,
      `issues: ${issues.join(",")} probe-failure: ${windowsAclProbeFailure()}`
      + ` probe-summary: ${JSON.stringify(windowsAclProbeSummary())}`)
      .toContain("writable")
  } finally {
    if (win32) spawnSync("icacls",
      [writable, "/remove:g", "*S-1-1-0"], { encoding: "utf8" })
    else chmodSync(writable, 0o755)
    if (junction) unlinkSync(junction)
    rmSync(root, { recursive: true, force: true })
  }
})

const T0 = Date.parse("2026-12-19T12:00:00.000Z")
function claimAt3() {
  let claim = createClaim({ site: "duckai", mode: "Chat",
    modality: "Text", provider: null, model: "ui-model-a",
    auth: "guest" }, { now: T0 })
  for (let level = 0; level <= 3; level++)
    claim = applyTierResult(claim,
      { level, status: "pass", code: null, evidence: {} }, { now: T0 })
  return claim
}

test("A3-6 caller/config errors are not recorded as model L4 failures", async () => {
  const claim = claimAt3()
  // Missing probe method: caller error, claim untouched.
  await expect(runModelTestTier({ claim, level: 4, probe: {},
    now: T0 })).rejects.toThrow("MODEL_TEST_PROBE_INVALID")
  // Bad maxRepairs / ttlMs / nonce source / decoration: config errors
  // refused before any dispatch, never a recorded tier failure.
  let dispatched = 0
  const probe = { sendTurn: async () => { dispatched++; throw new Error("x") },
    sendToolResult: async () => { dispatched++; throw new Error("x") } }
  await expect(runModelTestTier({ claim, level: 4, probe, now: T0,
    maxRepairs: 99 })).rejects.toThrow("MODEL_TEST_OPTION_INVALID")
  await expect(runModelTestTier({ claim, level: 4, probe, now: T0,
    ttlMs: -1 })).rejects.toThrow("MODEL_TEST_OPTION_INVALID")
  await expect(runModelTestTier({ claim, level: 4, probe, now: T0,
    nonceSource: () => "bad" })).rejects.toThrow("MODEL_TEST_NONCE_INVALID")
  await expect(runModelTestTier({ claim, level: 4, probe, now: T0,
    decoration: { stripPrefix: 42 } }))
    .rejects.toThrow("MODEL_TEST_OPTION_INVALID")
  expect(dispatched).toBe(0)
  expect(claim.history.filter((e) => e.level === 4)).toEqual([])
  expect(markerFailedOf(claim, { now: T0 })).toBe(false)
})

test("A3-6b NaN clock never inflates a claim; invalid claim fails closed", () => {
  let claim = createClaim({ site: "duckai", mode: "Chat",
    modality: "Text", provider: null, model: "ui-model-a",
    auth: "guest" }, { now: 1000 })
  claim = applyTierResult(claim,
    { level: 0, status: "pass", code: null, evidence: {} }, { now: 1000 })
  // Tier expired long before the wall clock; NaN must not revive it.
  expect(effectiveLevel(claim, Number.NaN)).toBe(-1)
  expect(markerFailedOf({}, { now: T0 })).toBe(true)
  expect(markerFailedOf(null, { now: T0 })).toBe(true)
})

test("A3-7 guard repair prompt keeps the format block with many tools", () => {
  const tools = Array.from({ length: 64 }, (_, i) => ({
    function: { name: `tool_${i}_${"x".repeat(56)}` } }))
  const prompt = buildGuardRepairPrompt(
    { action: "repair", reason: "marker-drift",
      drift: { kinds: ["lowercase-marker"] } },
    { tools }, 1)
  expect(prompt.length).toBeLessThanOrEqual(4000)
  expect(prompt).toContain(TOOL_CALL_CLOSE)
  expect(prompt).toContain("Guard repair attempt 1 of 2.")
})

test("A3-7b guard restore refuses reset counters and dropped records", () => {
  const snapshot = snapshotGuardState(createAgentGuardState())
  expect(() => restoreGuardState(
    { ...snapshot, answerRepairStreak: "2" }))
    .toThrow("BROWSER_AGENT_GUARD_INVALID_INPUT")
  expect(() => restoreGuardState(
    { ...snapshot, driftStreak: -1 }))
    .toThrow("BROWSER_AGENT_GUARD_INVALID_INPUT")
  expect(() => restoreGuardState(
    { ...snapshot, calls: [{ hash: "bad", name: "read_file",
      resultHash: null, isError: false, completed: false }] }))
    .toThrow("BROWSER_AGENT_GUARD_INVALID_INPUT")
  expect(() => restoreGuardState(
    { ...snapshot, guidanceHash: "not-a-hash" }))
    .toThrow("BROWSER_AGENT_GUARD_INVALID_INPUT")
  expect(restoreGuardState(snapshot)).toEqual(snapshot)
})

test("A3-7c drift scan covers the tail of a long answer", () => {
  const text = `${"x".repeat(200_000)}\n[[maxrouter_tool_call]]\n`
    + `{"name":"read_file","arguments":{}}\n[[/maxrouter_tool_call]]`
  expect(detectMarkerDrift(text).drift).toBe(true)
})

const user = (content) => ({ role: "user", content })
const assistant = (content) => ({ role: "assistant", content })
const callMsg = (id, name = "read_file") => ({
  role: "assistant", content: null,
  tool_calls: [{ id, type: "function",
    function: { name, arguments: JSON.stringify({ path: "a.txt" }) } }]
})

test("A3-8 compaction proof binds pending tool name and indices", () => {
  const messages = [{ role: "system", content: "sys" }]
  for (let i = 0; i < 30; i++) {
    messages.push(user(`step ${i}`), assistant(`done ${i}`))
  }
  messages.push(callMsg("call-pending", "read_file"))
  const plan = planCompaction(messages, { summary: "summary text",
    force: true, keepRecentMessages: 4,
    pendingToolCallId: "call-pending", now: 1_700_000_000_000 })
  expect(verifyCompaction({ originalMessages: messages,
    compactedMessages: plan.compactedMessages, record: plan.record,
    summary: "summary text" })).toBe(true)

  const forge = (patch) => {
    const record = JSON.parse(JSON.stringify(plan.record))
    patch(record)
    record.integrity = compactionRecordIntegrity(record)
    return record
  }
  // Forged pending tool name (integrity recomputed) still fails proof.
  expect(() => verifyCompaction({ originalMessages: messages,
    compactedMessages: plan.compactedMessages,
    record: forge((r) => { r.pendingToolCall.name = "edit_file" }),
    summary: "summary text" })).toThrow("BROWSER_COMPACTION_PROOF_FAILED")
  // Forged summarized indices fail proof.
  expect(() => verifyCompaction({ originalMessages: messages,
    compactedMessages: plan.compactedMessages,
    record: forge((r) => { r.summarized.firstIndex += 1 }),
    summary: "summary text" }))
    .toThrow(/BROWSER_COMPACTION_(PROOF_FAILED|RECORD_CORRUPT)/)
  expect(() => verifyCompaction({ originalMessages: messages,
    compactedMessages: plan.compactedMessages,
    record: forge((r) => { r.summarized.lastIndex -= 1 }),
    summary: "summary text" }))
    .toThrow(/BROWSER_COMPACTION_(PROOF_FAILED|RECORD_CORRUPT)/)
  // Continuation: tool result naming a different tool than the
  // pending call fails closed.
  expect(() => verifyContinuation({ record: plan.record,
    presentedMessages: [...plan.compactedMessages,
      { role: "tool", tool_call_id: "call-pending",
        name: "edit_file", content: "ok" }] }))
    .toThrow("BROWSER_COMPACTION_PENDING_TOOL_CALL_UNPROVABLE")
  expect(verifyContinuation({ record: plan.record,
    presentedMessages: [...plan.compactedMessages,
      { role: "tool", tool_call_id: "call-pending",
        name: "read_file", content: "ok" }] }).pendingSatisfied).toBe(true)
  // A history whose tool result names another tool is invalid.
  expect(() => messageKeysOf([user("hi"), callMsg("c1", "read_file"),
    { role: "tool", tool_call_id: "c1", name: "edit_file",
      content: "ok" }])).toThrow("BROWSER_TOOL_HISTORY_INVALID")
})
