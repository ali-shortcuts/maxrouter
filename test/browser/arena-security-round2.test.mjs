// Arena security round 2 (union of both suites): forged unkeyed
// snapshots and account identity binding; routing input bounds,
// bug-monitor name leakage, lock/symlink TOCTOU, and
// guardDispatch/dispatchEligible consistency. Synthetic fixture
// only; Arena stays fail-closed, no website traffic, no dispatch.
import { test, expect } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile }
  from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ARENA_SECTIONS, ArenaSectionSwitcher, arenaSectionIdentity,
  createArenaSwitcherFixtureDom, validateArenaObservation,
  ARENA_SWITCHER_FIXTURE_SECTIONS
} from "../../src/browser/arena-switcher.mjs"
import { arenaConversationScope, routeArenaRequest,
  parseArenaRoutingHints } from "../../src/browser/arena-routing.mjs"
import { appendBugEvent, bugMonitorPaths, classifyBugError,
  sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"

const FP_A = `arena-account-${"a".repeat(64)}`
const FP_B = `arena-account-${"b".repeat(64)}`
const digest = (text) => createHash("sha256").update(text).digest("hex")
const forge = (snapshot, patch) => {
  const { integrity: _drop, ...body } = { ...snapshot, ...patch }
  return { ...body, integrity: digest(JSON.stringify(body)) }
}
const rejectsWith = async (promise, code) => {
  let error = null
  try { await promise } catch (caught) { error = caught }
  expect(error, `expected rejection ${code}`).not.toBeNull()
  expect(error.message).toContain(code)
  expect(error.automaticRetry).toBe(false)
  return error
}
function harness(fixtureOptions = {}) {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  const switcher = new ArenaSectionSwitcher({
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: () => 1_700_000_000_000 })
  const restore = (snapshot) => ArenaSectionSwitcher.restore(snapshot, {
    driver: fixture.driver, sections: ARENA_SWITCHER_FIXTURE_SECTIONS,
    fixture: true, clock: () => 1_700_000_000_000 })
  return { fixture, switcher, restore }
}
// A legit snapshot to forge from: integrity is unkeyed, so anyone
// can recompute it after patching any field.
async function legitSnapshot() {
  const { switcher } = harness()
  await switcher.switchTo("code")
  return switcher.snapshot()
}
const MAPPED = { mappedSections: ["text", "code"],
  sectionLabels: { text: ["model-a"], code: ["model-a"] } }
const routed = (extra = {}) => routeArenaRequest({
  explicitSection: "text", explicitModelLabel: "model-a",
  current: { section: "text", turnState: "idle" },
  availability: MAPPED, ...extra })
const SIGNED_IN = Object.fromEntries(ARENA_SECTIONS.map((s) => [
  s.id, { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
const signedInSwitcher = (fixtureOptions = {}) => {
  const fixture = createArenaSwitcherFixtureDom(fixtureOptions)
  return { fixture, switcher: new ArenaSectionSwitcher(
    { driver: fixture.driver, sections: SIGNED_IN }) }
}

test("forged pre-activation snapshot: resume/switchTo never click without owner re-authorization", async () => {
  const good = await legitSnapshot()
  for (const phase of ["requested", "source-verified", "stalled"]) {
    const { fixture, restore } = harness()
    const forged = forge(good, { phase, from: "text", to: "code",
      activationAttempted: false, announced: false,
      stopKind: phase === "stalled" ? "challenge" : null,
      checkpointPhase: phase === "stalled" ? "paused-challenge" : "ready" })
    const restored = restore(forged)
    await rejectsWith(restored.resume(),
      "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
    await rejectsWith(restored.switchTo("code"),
      "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
    // A snapshot-carried flag is forgeable and authorizes nothing:
    // only the live call argument counts.
    expect(fixture.counters.activations).toEqual([])
    const result = await restored.resume(
      { explicitOwnerReauthorization: true })
    expect(result.section).toBe("code")
    expect(fixture.counters.activations).toEqual(["code"])
  }
})

test("restored completed snapshot: fresh switchTo cannot launder distrust", async () => {
  const good = await legitSnapshot()
  expect(good.phase).toBe("completed")
  for (const patch of [{}, { accountFingerprintHash: null }]) {
    const { fixture, restore } = harness()
    const restored = restore(forge(good, patch))
    const observes = fixture.counters.observes
    await rejectsWith(restored.switchTo("text"),
      "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
    await rejectsWith(
      restored.switchTo("text", { explicitOwnerReauthorization: "yes" }),
      "BROWSER_ARENA_SWITCH_CONFLICT")
    // Refused before the driver is touched: no observe, no click,
    // and the guard still refuses afterwards (not laundered).
    expect(fixture.counters.observes).toBe(observes)
    expect(fixture.counters.activations).toEqual([])
    await rejectsWith(restored.guardDispatch("code"),
      "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
    const landed = await restored.switchTo("text",
      { explicitOwnerReauthorization: true })
    expect(landed.section).toBe("text")
    // Fixture page already sits in Text: verification, no click.
    expect(fixture.counters.activations).toEqual([])
  }
})

test("forged explicit-owner-choice and retry flags authorize nothing after restore", async () => {
  const good = await legitSnapshot()
  // Forged Auto switch claiming explicit owner choice in-snapshot.
  const auto = harness()
  const forgedAuto = forge(good, { phase: "requested", from: "text",
    to: "auto", activationAttempted: false, announced: false,
    explicitOwnerChoice: true, explicitModelLabelHash: null,
    checkpointPhase: "ready" })
  const restoredAuto = auto.restore(forgedAuto)
  await rejectsWith(restoredAuto.resume(
    { explicitOwnerReauthorization: true }),
    "ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  expect(auto.fixture.counters.activations).toEqual([])
  const landed = await restoredAuto.resume(
    { explicitOwnerReauthorization: true, explicitOwnerChoice: true })
  expect(landed.section).toBe("auto")
  expect(auto.fixture.counters.activations).toEqual(["auto"])
  // Forged activation-attempted + live retry flag, but no owner
  // re-authorization of the restored snapshot: still no click.
  const retry = harness()
  const forgedRetry = forge(good, { phase: "stalled", from: "text",
    to: "code", activationAttempted: true, announced: false,
    stopKind: "unknown", checkpointPhase: "failed-resumable" })
  const restoredRetry = retry.restore(forgedRetry)
  await rejectsWith(restoredRetry.resume(
    { explicitRetryActivation: true }),
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
  expect(retry.fixture.counters.activations).toEqual([])
  await restoredRetry.resume({ explicitRetryActivation: true,
    explicitOwnerReauthorization: true })
  expect(retry.fixture.counters.activations).toEqual(["code"])
})

test("terms stop snapshots map to paused-terms, never failed-resumable", async () => {
  const good = await legitSnapshot()
  for (const stopKind of ["terms-gate", "terms-required"]) {
    const { restore } = harness()
    const base = { phase: "stalled", from: "text", to: "code",
      activationAttempted: false, announced: false, stopKind }
    expect(() => restore(forge(good,
      { ...base, checkpointPhase: "failed-resumable" })))
      .toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
    const restored = restore(forge(good,
      { ...base, checkpointPhase: "paused-terms" }))
    expect(restored.snapshot().checkpointPhase).toBe("paused-terms")
  }
})

test("identity scope binds the account fingerprint; unknown/raw fail closed, no raw leak", async () => {
  const a = arenaSectionIdentity("text", { label: "fixture-model-a",
    accountState: "signed-in", accountFingerprint: FP_A })
  const b = arenaSectionIdentity("text", { label: "fixture-model-a",
    accountState: "signed-in", accountFingerprint: FP_B })
  expect(a.scopeKey).not.toBe(b.scopeKey)
  expect(a.accountFingerprintHash).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(a)).not.toContain(FP_A)
  // Signed-in with unknown fingerprint proves no identity.
  expect(() => arenaSectionIdentity("text", { label: "fixture-model-a",
    accountState: "signed-in" }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(() => arenaSectionIdentity("text", { label: "fixture-model-a",
    accountState: "signed-in", accountFingerprint: null }))
    .toThrow("BROWSER_ARENA_IDENTITY_UNPROVEN")
  // A raw account ID / email is never accepted (so never stored,
  // logged or echoed): only the opaque hashed form crosses.
  for (const raw of ["user@example.com", "acct-12345", "a".repeat(64)]) {
    let error = null
    try {
      arenaSectionIdentity("text", { label: "fixture-model-a",
        accountState: "signed-in", accountFingerprint: raw })
    } catch (caught) { error = caught }
    expect(error?.code).toBe("BROWSER_ARENA_IDENTITY_UNPROVEN")
    expect(error.message).not.toContain(raw)
  }
  const { fixture } = harness()
  const obs = await fixture.driver.observe()
  expect(obs.accountFingerprint).toMatch(/^arena-account-[a-f0-9]{64}$/)
  expect(() => validateArenaObservation(
    { ...obs, accountFingerprint: "user@example.com" }))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
  // Fingerprint claimed while not signed-in is contradictory.
  expect(() => validateArenaObservation(
    { ...obs, accountState: "guest" }))
    .toThrow("BROWSER_ARENA_OBSERVATION_INVALID")
})

test("unknown or changed account blocks switch, guard and restored resume", async () => {
  // Unknown fingerprint: no click at all.
  const unknown = harness()
  unknown.fixture.setAccountFingerprint(null)
  await rejectsWith(unknown.switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(unknown.fixture.counters.activations).toEqual([])
  // Account changes during activation: identity drift, no dispatch.
  const changed = harness({ accountFingerprint: FP_A,
    onActivate: (id, api) => api.setAccountFingerprint(FP_B) })
  await rejectsWith(changed.switcher.switchTo("code"),
    "BROWSER_ARENA_IDENTITY_DRIFT")
  expect(changed.switcher.dispatchEligible("code")).toBe(false)
  // Guard after a clean switch refuses a changed/unknown account.
  const guarded = harness({ accountFingerprint: FP_A })
  const signedIn = new ArenaSectionSwitcher({
    driver: guarded.fixture.driver,
    sections: Object.fromEntries(ARENA_SECTIONS.map((s) => [s.id,
      { mapped: true, evidenceSource: "signed-in-owner-machine" }])),
    clock: () => 1_700_000_000_000 })
  await signedIn.switchTo("code")
  expect(signedIn.dispatchEligible("code")).toBe(true)
  const snapshot = signedIn.snapshot()
  expect(snapshot.accountFingerprintHash).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(snapshot)).not.toContain(FP_A)
  guarded.fixture.setAccountFingerprint(FP_B)
  await rejectsWith(signedIn.guardDispatch("code"),
    "BROWSER_ARENA_IDENTITY_DRIFT")
  expect(signedIn.dispatchEligible("code")).toBe(false)
  guarded.fixture.setAccountFingerprint(null)
  await rejectsWith(signedIn.guardDispatch("code"),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  // Restored snapshot under a changed account: even owner
  // re-authorization cannot carry the checkpoint across accounts.
  guarded.fixture.setAccountFingerprint(FP_B)
  guarded.fixture.setSection("text")
  const forged = forge(snapshot, { phase: "requested", from: "text",
    to: "code", activationAttempted: false, announced: false,
    checkpointPhase: "ready" })
  const restored = ArenaSectionSwitcher.restore(forged, {
    driver: guarded.fixture.driver,
    sections: Object.fromEntries(ARENA_SECTIONS.map((s) => [s.id,
      { mapped: true, evidenceSource: "signed-in-owner-machine" }])),
    clock: () => 1_700_000_000_000 })
  const before = guarded.fixture.counters.activations.length
  await rejectsWith(restored.resume(
    { explicitOwnerReauthorization: true }),
    "BROWSER_ARENA_IDENTITY_DRIFT")
  expect(guarded.fixture.counters.activations).toHaveLength(before)
})

test("pre-fingerprint (v2) snapshot restores but never clicks or verifies", async () => {
  const good = await legitSnapshot()
  const { accountFingerprintHash: _drop, ...v2body } = good
  const v2 = forge({ ...v2body, version: 2 }, { phase: "requested",
    from: "text", to: "code", activationAttempted: false,
    announced: false, checkpointPhase: "ready" })
  const { fixture, restore } = harness()
  const restored = restore(v2)
  await rejectsWith(restored.resume(
    { explicitOwnerReauthorization: true }),
    "BROWSER_ARENA_IDENTITY_UNPROVEN")
  expect(fixture.counters.activations).toEqual([])
})

test("routing conversation/checkpoint scope binds the account fingerprint", () => {
  const a = arenaConversationScope("code", "conv-1", FP_A)
  const b = arenaConversationScope("code", "conv-1", FP_B)
  expect(a.scopeKey).not.toBe(b.scopeKey)
  expect(a.scopeKey).not.toContain("conv-1")
  expect(JSON.stringify(a)).not.toContain(FP_A)
  expect(arenaConversationScope("code", "conv-1").scopeKey).toBeNull()
  expect(arenaConversationScope("code", "conv-1", "user@example.com")
    .scopeKey).toBeNull()
  const route = (current) => routeArenaRequest({ intent: "coding",
    availability: { mappedSections: ["text", "code"] }, current })
  const base = { section: "code", turnState: "idle",
    conversationId: "conv-1", checkpointSection: "code",
    checkpointConversationId: "conv-1", checkpointTurnState: "idle" }
  expect(route({ ...base, accountFingerprint: FP_A,
    checkpointAccountFingerprint: FP_A })
    .identity.checkpointReusable).toBe(true)
  expect(route({ ...base, accountFingerprint: FP_B,
    checkpointAccountFingerprint: FP_A })
    .identity.checkpointReusable).toBe(false)
  expect(route(base).identity.checkpointReusable).toBe(false)
  expect(route(base).identity.scopeKey).toBeNull()
})

test("routing: over-long/control/bidi labels fail closed, never throw or echo", () => {
  for (const label of ["m".repeat(129), "m".repeat(1000),
      "model\u0007-a", "model\n-a", "model\u0085-a",
      "model\u202e-a", "model\u2066-a", "model\u202a-a"]) {
    const decision = routed({ explicitModelLabel: label,
      availability: { mappedSections: ["text"],
        sectionLabels: { text: [label] } } })
    expect(decision.dispatchAllowed, JSON.stringify(label)).toBe(false)
    expect(decision.code).toBe("INVALID_ARENA_ROUTING_HINT")
    expect(decision.reason).not.toContain(label)
    expect(decision.modelLabel).toBeNull()
  }
  // Owner-choice labels carry the same bound.
  const owner = routeArenaRequest({
    ownerChoice: { explicit: true, section: "text",
      modelLabel: "model\u202e-a" },
    current: { section: "text", turnState: "idle" },
    availability: MAPPED })
  expect(owner.dispatchAllowed).toBe(false)
  expect(owner.code).toBe("INVALID_ARENA_ROUTING_HINT")
  // A label at the bound still routes when catalogued.
  const atBound = "m".repeat(128)
  expect(routed({ explicitModelLabel: atBound,
    availability: { mappedSections: ["text"],
      sectionLabels: { text: [atBound] } } }).dispatchAllowed).toBe(true)
})

test("routing: catalogue/locked labels are bounded evidence", () => {
  // One over-long or bidi-spoof catalogue row taints the catalogue:
  // membership evidence is malformed, never a row to skip.
  for (const row of ["x".repeat(257), "evil\u202e-row", "evil\u0007-row"]) {
    const decision = routed({ availability: {
      mappedSections: ["text"], sectionLabels: { text: ["model-a", row] } } })
    expect(decision.dispatchAllowed, JSON.stringify(row)).toBe(false)
    expect(decision.code).toBe("ARENA_LABEL_CATALOGUE_REQUIRED")
  }
  // Locked-label evidence with an over-long row is malformed input,
  // not a list to scan unbounded.
  const locked = routed({ lockedModelLabels: ["x".repeat(257)] })
  expect(locked.dispatchAllowed).toBe(false)
  expect(locked.code).toBe("INVALID_ARENA_ROUTING_HINT")
})

test("routing: availability arrays are bounded", () => {
  const huge = Array.from({ length: 10_000 }, () => "text")
  for (const availability of [
      { mappedSections: huge },
      { mappedSections: ["text"], lockedSections: huge },
      { mappedSections: ["text"],
        sectionLabels: { text: Array.from({ length: 10_000 },
          (_, i) => `model-${i}`) } }]) {
    const decision = routed({ availability })
    expect(decision.dispatchAllowed).toBe(false)
    expect(decision.code).toBe("INVALID_ARENA_ROUTING_HINT")
  }
  const locked = routed({
    lockedModelLabels: Array.from({ length: 10_000 }, (_, i) => `m-${i}`) })
  expect(locked.dispatchAllowed).toBe(false)
  expect(locked.code).toBe("INVALID_ARENA_ROUTING_HINT")
  // Ordinary catalogues still route.
  expect(routed().dispatchAllowed).toBe(true)
})

test("routing: hint keys/values are bounded and never echoed", () => {
  const evilKey = `evil\u202e${"k".repeat(500)}`
  const decision = routed({ hints: { [evilKey]: true } })
  expect(decision.dispatchAllowed).toBe(false)
  expect(decision.code).toBe("INVALID_ARENA_ROUTING_HINT")
  expect(decision.reason).not.toContain("evil")
  expect(decision.reason).not.toContain("\u202e")
  // Over-long section hints (direct, metadata, explicit) fail closed
  // without the value riding into the reason.
  const longSection = `text${"x".repeat(500)}`
  for (const input of [
      { hints: { section: longSection } },
      { metadata: { maxrouter: { arenaSection: longSection } } },
      { explicitSection: longSection }]) {
    const d = routeArenaRequest({ availability: MAPPED, ...input })
    expect(d.dispatchAllowed).toBe(false)
    expect(d.reason).not.toContain(longSection)
  }
  expect(() => parseArenaRoutingHints(
    { maxrouter: { arenaSection: longSection } }))
    .toThrow("INVALID_ARENA_ROUTING_HINT")
  // A spoofed turnState never rides into the switch refusal reason.
  const spoof = routeArenaRequest({ intent: "coding",
    availability: MAPPED,
    current: { section: "search", turnState: "generating\u202e-evil" } })
  expect(spoof.dispatchAllowed).toBe(false)
  expect(spoof.reason).not.toContain("\u202e")
  expect(spoof.reason).not.toContain("evil")
})

test("bug monitor: arbitrary names have no field to leak through", () => {
  const event = sanitizeBugEvent({
    site: "arena", operation: "chat", stage: "chat-dispatch",
    outcome: "failed",
    model: { id: "ui2-ali-private-project-name",
      label: "GPT Example", mode: "Ali Private Mode",
      modality: "Ali Clinic", provider: "Example", section: "text" },
    error: Object.assign(new Error("BROWSER_LAYOUT_CHANGED: detail"),
      { name: "AliPrivateProjectError" }) })
  expect(event.error.name).toBe("Error")
  expect(event.model.id).toBeNull()
  expect(event.model.mode).toBeNull()
  expect(event.model.modality).toBeNull()
  expect(JSON.stringify(event)).not.toContain("Ali")
  // Known names and taxonomy values survive: the record stays useful.
  expect(classifyBugError(Object.assign(new Error("x"),
    { name: "TimeoutError" })).name).toBe("TimeoutError")
  expect(classifyBugError(Object.assign(new Error("x"),
    { name: "LayoutError" })).name).toBe("LayoutError")
  const known = sanitizeBugEvent({ site: "arena",
    model: { id: `ui2-${"a".repeat(32)}`, label: "GPT Example",
      mode: "Chat", modality: "Web Search", section: "search" } })
  expect(known.model).toMatchObject({ id: `ui2-${"a".repeat(32)}`,
    mode: "Chat", modality: "Web Search" })
})

test("bug monitor: stale lock is broken, symlink lock is refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-sec2-"))
  try {
    const paths = bugMonitorPaths({ root })
    const dir = join(root, "diagnostics")
    await mkdir(dir, { recursive: true })
    const lockPath = join(dir, ".maxrouter-bugs.lock")
    await writeFile(lockPath, "dead-token\n0\n")
    const past = new Date(Date.now() - 60_000)
    await utimes(lockPath, past, past)
    const appended = await appendBugEvent(
      { site: "arena", operation: "chat", stage: "chat-dispatch",
        outcome: "succeeded" }, { root })
    expect(appended.event.site).toBe("arena")
    expect(await readFile(paths.events, "utf8")).toContain("arena")
    if (process.platform !== "win32") {
      const victim = join(root, "victim.txt")
      await writeFile(victim, "keep")
      await symlink(victim, lockPath)
      await expect(appendBugEvent(
        { site: "arena", operation: "chat", stage: "chat-dispatch",
          outcome: "succeeded" }, { root }))
        .rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
      expect(await readFile(victim, "utf8")).toBe("keep")
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("guardDispatch success and dispatchEligible agree (fresh stay)", async () => {
  const { fixture, switcher } = signedInSwitcher()
  expect(switcher.dispatchEligible("text")).toBe(false)
  const guard = await switcher.guardDispatch("text")
  expect(guard.dispatchEligible).toBe(true)
  expect(switcher.dispatchEligible("text")).toBe(true)
  expect(switcher.dispatchEligible("code")).toBe(false)
  expect(switcher.currentSection).toBe("text")
  expect(fixture.counters.activations).toEqual([])
  // The guard-established state snapshots/restores as a completed
  // already-there verification, eligible only after re-verification.
  const restored = ArenaSectionSwitcher.restore(switcher.snapshot(),
    { driver: fixture.driver, sections: SIGNED_IN })
  expect(restored.dispatchEligible("text")).toBe(false)
  // Restored state is untrusted: the guard alone must not launder
  // it into eligibility; explicit owner re-authorization is
  // required, exactly like resume.
  await rejectsWith(restored.guardDispatch("text"),
    "BROWSER_ARENA_SNAPSHOT_REAUTHORIZATION_REQUIRED")
  expect(restored.dispatchEligible("text")).toBe(false)
  const reguard = await restored.guardDispatch("text",
    { explicitOwnerReauthorization: true })
  expect(reguard.dispatchEligible).toBe(true)
  expect(restored.dispatchEligible("text")).toBe(true)
})

test("guardDispatch never launders an unresolved switch into eligibility", async () => {
  // Uncertain turn checkpointed mid-switch: guard refuses, coded.
  const { fixture, switcher } = signedInSwitcher(
    { turnState: "dispatched-uncertain" })
  await rejectsWith(switcher.switchTo("code", { turnSequence: 3 }),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  fixture.setTurnState("between-turns")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(switcher.dispatchEligible("text")).toBe(false)
  // Stalled switch (challenge after activation): guard is not a
  // resume bypass; resume() completes it, then guard agrees.
  const second = signedInSwitcher()
  second.fixture.setChallenge(true)
  await rejectsWith(second.switcher.switchTo("code"),
    "BROWSER_CAPTCHA_REQUIRED")
  second.fixture.setChallenge(false)
  await rejectsWith(second.switcher.guardDispatch("code"),
    "BROWSER_ARENA_SWITCH_CONFLICT")
  expect(second.switcher.dispatchEligible("code")).toBe(false)
  await second.switcher.resume()
  expect(second.switcher.dispatchEligible("code")).toBe(true)
  const guard = await second.switcher.guardDispatch("code")
  expect(guard.dispatchEligible).toBe(true)
  expect(second.switcher.dispatchEligible("code")).toBe(true)
})

test("guardDispatch after drift to another section re-verifies coherently", async () => {
  const { fixture, switcher } = signedInSwitcher()
  await switcher.switchTo("code")
  expect(switcher.dispatchEligible("code")).toBe(true)
  // Page manually moved back to Text: guarding Text proves the live
  // section; eligibility and snapshot must name Text, not stale Code.
  fixture.setSection("text")
  const guard = await switcher.guardDispatch("text")
  expect(guard.dispatchEligible).toBe(true)
  expect(switcher.dispatchEligible("text")).toBe(true)
  expect(switcher.dispatchEligible("code")).toBe(false)
  expect(switcher.snapshot()).toMatchObject(
    { phase: "completed", from: "text", to: "text" })
  expect(fixture.counters.activations).toEqual(["code"])
})

test("failed idle guard snapshots restore; uncertain guard checkpoints", async () => {
  const { fixture, switcher } = signedInSwitcher()
  const wrong = await rejectsWith(switcher.guardDispatch("code"),
    "BROWSER_ARENA_WRONG_SECTION")
  expect(wrong.snapshot.phase).toBe("idle")
  const restored = ArenaSectionSwitcher.restore(wrong.snapshot,
    { driver: fixture.driver, sections: SIGNED_IN })
  expect(restored.dispatchEligible("text")).toBe(false)
  // A guard that observes an uncertain turn checkpoints it: after
  // the surface calms, guarding still refuses instead of forgetting.
  fixture.setTurnState("dispatched-uncertain")
  const uncertain = await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(uncertain.snapshot).toMatchObject({ phase: "stalled",
    dispatchState: "uncertain", from: "text", to: "text" })
  fixture.setTurnState("between-turns")
  await rejectsWith(switcher.guardDispatch("text"),
    "BROWSER_ARENA_SWITCH_UNCERTAIN_TURN")
  expect(switcher.dispatchEligible("text")).toBe(false)
})

test("explicit-false clears label: snapshot round-trips coherently", async () => {
  const { switcher, restore } = harness()
  await switcher.switchTo("text", { explicitOwnerChoice: true,
    explicitModelLabel: "Max Router" }).catch(() => {})
  const back = await switcher.switchTo("text",
    { explicitOwnerChoice: false }).catch((e) => e)
  const snapshot = switcher.snapshot()
  expect(snapshot.explicitOwnerChoice).toBe(false)
  expect(snapshot.explicitModelLabelHash).toBeNull()
  expect(() => restore(snapshot)).not.toThrow()
  void back
})

test("assertSection is observational: stop/drift never brick state", async () => {
  const { fixture, switcher, restore } = harness()
  fixture.setChallenge(true)
  await rejectsWith(switcher.assertSection("text"),
    "BROWSER_CAPTCHA_REQUIRED")
  expect(switcher.phase).toBe("idle")
  expect(() => restore(switcher.snapshot())).not.toThrow()
  fixture.setChallenge(false)
  await switcher.switchTo("code")
  fixture.setChallenge(true)
  await rejectsWith(switcher.assertSection("code"),
    "BROWSER_CAPTCHA_REQUIRED")
  expect(switcher.phase).toBe("completed")
  fixture.setChallenge(false)
  fixture.setSection("search")
  await rejectsWith(switcher.assertSection("code"),
    "BROWSER_ARENA_SECTION_DRIFT")
  expect(switcher.phase).toBe("completed")
  expect(() => restore(switcher.snapshot())).not.toThrow()
})

test("identity-less stalled snapshot is rejected on restore", async () => {
  const good = await legitSnapshot()
  const { restore } = harness()
  const forged = forge(good, { phase: "stalled", switchId: null,
    from: null, to: null, stopKind: null,
    checkpointPhase: "failed-resumable" })
  expect(() => restore(forged)).toThrow("BROWSER_ARENA_SNAPSHOT_INVALID")
})
