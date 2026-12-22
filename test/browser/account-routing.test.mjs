import { test, expect } from "bun:test"
import {
  ACCOUNT_IDENTITY_VERSION, normalizeAccountSlot, accountSlotDigest,
  createAccountModelIdentity, parseAccountModelId,
  validateAccountModelIdentity, accountCatalogueKey,
  AccountCatalogue, BLOCK_KINDS, decideBlockedDispatch,
  planExplicitAccountSwitch, AccountDispatchGate
} from "../../src/browser/account-routing.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"

// Lane B (multi-account identity/catalogue/routing) fixture proof.
// Pure logic only: no browser, no login, no website traffic, no
// invented models. Two account slots on one site expose the same UI
// value; every assertion is about those identities never colliding,
// never being selected implicitly, and never failing over silently.

const arenaChat = { site: "arena", mode: "Chat", modality: "Text" }
const rows = [
  { value: "model-x", name: "Model X" },
  { value: "model-y", name: "Model Y" }
]
function twoAccountCatalogue() {
  const catalogue = new AccountCatalogue()
  catalogue.registerCatalogue("work", arenaChat, rows)
  catalogue.registerCatalogue("personal", arenaChat, rows)
  return catalogue
}
const idOf = (catalogue, slot, value = "model-x") =>
  catalogue.list(slot).find((entry) => entry.identity.value === value).id

// --- Account slot -----------------------------------------------------------

test("account slots are bounded opaque tokens, case-normalized, never emails or URLs", () => {
  expect(normalizeAccountSlot(" Work-1 ")).toBe("work-1")
  expect(normalizeAccountSlot("guest")).toBe("guest")
  for (const bad of ["", "  ", "a@b.example", "https://x.example", "a/b",
    "a b", "-lead", ".lead", "a..b", "x".repeat(65), 42, null, undefined])
    expect(() => normalizeAccountSlot(bad)).toThrow(/INVALID_ACCOUNT_SLOT/)
  // Case variants are one slot, so they cannot become two accounts
  // whose identities a host could confuse.
  expect(accountSlotDigest("Work")).toBe(accountSlotDigest("work"))
  expect(accountSlotDigest("work")).not.toBe(accountSlotDigest("personal"))
  expect(accountSlotDigest("work")).toMatch(/^[0-9a-f]{32}$/)
})

// --- Account-scoped identity --------------------------------------------------

test("the same model under two accounts is two identities; neither equals the unscoped ui2 id", () => {
  const work = createAccountModelIdentity({ accountSlot: "work", ...arenaChat, value: "model-x", name: "Model X" })
  const personal = createAccountModelIdentity({ accountSlot: "personal", ...arenaChat, value: "model-x", name: "Model X" })
  const unscoped = createModelIdentity({ ...arenaChat, value: "model-x", name: "Model X" })
  expect(work.version).toBe(ACCOUNT_IDENTITY_VERSION)
  expect(work.id).toMatch(/^ui3-[0-9a-f]{32}$/)
  expect(work.id).not.toBe(personal.id)
  expect(work.id).not.toBe(unscoped.id)
  expect(personal.id).not.toBe(unscoped.id)
  // The ui2 base identity is carried for migration/diagnostics, and is
  // identical across accounts: it must never be used as the selection.
  expect(work.baseModelId).toBe(unscoped.id)
  expect(personal.baseModelId).toBe(unscoped.id)
  expect(work.accountSlot).toBe("work")
  expect(work.accountDigest).toBe(accountSlotDigest("work"))
  expect(validateAccountModelIdentity(work)).toBe(true)
  expect(validateAccountModelIdentity({ ...work, accountSlot: "personal" })).toBe(false)
  expect(validateAccountModelIdentity({ ...work, id: personal.id })).toBe(false)
  expect(validateAccountModelIdentity(unscoped)).toBe(false)
  expect(parseAccountModelId(work.id)).toEqual(
    { version: 3, kind: "account-scoped", digest: work.id.slice(4) })
  expect(parseAccountModelId(unscoped.id)).toBeNull()
  // Deterministic: re-deriving the same tuple is the same identity.
  expect(createAccountModelIdentity({ accountSlot: "WORK", ...arenaChat, value: "model-x" }).id)
    .toBe(work.id)
})

test("account identity inherits model-identity scope rules (Arena Battle rejected, router flagged)", () => {
  expect(() => createAccountModelIdentity(
    { accountSlot: "work", site: "arena", mode: "Battle", value: "model-x" }))
    .toThrow(/Side-by-Side/)
  const router = createAccountModelIdentity(
    { accountSlot: "work", ...arenaChat, value: "maxrouter", name: "MaxRouter" })
  expect(router.kind).toBe("router")
  expect(router.orchestratorChosen).toBe(true)
  expect(() => createAccountModelIdentity({ ...arenaChat, value: "model-x" }))
    .toThrow(/INVALID_ACCOUNT_SLOT/)
})

test("catalogue keys differ per account and per scope, stable within one account", () => {
  const workChat = accountCatalogueKey({ accountSlot: "work", ...arenaChat })
  expect(workChat).toBe(accountCatalogueKey({ accountSlot: "WORK", ...arenaChat }))
  expect(workChat).not.toBe(accountCatalogueKey({ accountSlot: "personal", ...arenaChat }))
  expect(workChat).not.toBe(accountCatalogueKey(
    { accountSlot: "work", site: "arena", mode: "Chat", modality: "Code" }))
  expect(workChat).toMatch(/^acct-scope3-[0-9a-f]{32}$/)
})

// --- Catalogue per account ----------------------------------------------------

test("catalogues are stored per account: refresh or removal of one never touches the other", () => {
  const catalogue = twoAccountCatalogue()
  expect(catalogue.accounts()).toEqual(["personal", "work"])
  expect(catalogue.list("work").map((e) => e.id).sort())
    .not.toEqual(catalogue.list("personal").map((e) => e.id).sort())
  const personalBefore = catalogue.list("personal").map((e) => e.id)
  // Work catalogue changes (model-y gone); personal is untouched.
  catalogue.registerCatalogue("work", arenaChat, [rows[0]])
  expect(catalogue.list("work")).toHaveLength(1)
  expect(catalogue.list("personal").map((e) => e.id)).toEqual(personalBefore)
  catalogue.removeAccount("work")
  expect(catalogue.list("work")).toEqual([])
  expect(catalogue.list("personal")).toHaveLength(2)
})

test("conflicting names for one identity in one account are a collision, exact duplicates collapse", () => {
  const catalogue = new AccountCatalogue()
  expect(() => catalogue.registerCatalogue("work", arenaChat, [
    { value: "model-x", name: "Model X" },
    { value: "model-x", name: "Renamed X" }
  ])).toThrow(/IDENTITY_COLLISION/)
  const entries = catalogue.registerCatalogue("work", arenaChat, [rows[0], rows[0]])
  expect(entries).toHaveLength(1)
  // A failed registration leaves no partial catalogue behind.
  expect(() => catalogue.registerCatalogue("work", arenaChat, [
    { value: "model-z", name: "Model Z" }, { value: "", name: "Broken" }
  ])).toThrow()
  expect(catalogue.list("work").map((e) => e.identity.value)).toEqual(["model-x"])
})

// --- Explicit account+model selection -----------------------------------------

test("selection requires explicit account AND model, even with a single account registered", () => {
  const catalogue = new AccountCatalogue()
  catalogue.registerCatalogue("work", arenaChat, rows)
  const id = idOf(catalogue, "work")
  expect(() => catalogue.resolveSelection({ modelId: id }))
    .toThrow(/ACCOUNT_SELECTION_REQUIRED/)
  expect(() => catalogue.resolveSelection({ accountSlot: "work" }))
    .toThrow(/MODEL_SELECTION_REQUIRED/)
  expect(() => catalogue.resolveSelection({}))
    .toThrow(/ACCOUNT_SELECTION_REQUIRED/)
  const selection = catalogue.resolveSelection({ accountSlot: "work", modelId: id })
  expect(selection).toMatchObject({ accountSlot: "work", modelId: id, explicit: true })
  expect(selection.identity.value).toBe("model-x")
})

test("an identity from another account, an unscoped id, or an unknown id never reroutes", () => {
  const catalogue = twoAccountCatalogue()
  const workId = idOf(catalogue, "work")
  const personalId = idOf(catalogue, "personal")
  // Personal's identity presented under work: mismatch, not a switch
  // to personal and not a substitution of work's same-named model.
  expect(() => catalogue.resolveSelection({ accountSlot: "work", modelId: personalId }))
    .toThrow(/ACCOUNT_MODEL_MISMATCH/)
  const unscoped = createModelIdentity({ ...arenaChat, value: "model-x" }).id
  expect(() => catalogue.resolveSelection({ accountSlot: "work", modelId: unscoped }))
    .toThrow(/ACCOUNT_IDENTITY_REQUIRED/)
  expect(() => catalogue.resolveSelection(
    { accountSlot: "work", modelId: `ui3-${"0".repeat(32)}` }))
    .toThrow(/MODEL_NOT_IN_ACCOUNT_CATALOGUE/)
  expect(() => catalogue.resolveSelection({ accountSlot: "work", modelId: "model-x" }))
    .toThrow(/ACCOUNT_IDENTITY_REQUIRED/)
  expect(catalogue.resolveSelection({ accountSlot: "work", modelId: workId }).modelId)
    .toBe(workId)
})

test("resolveByValue is explicit and never invents or auto-registers a model", () => {
  const catalogue = twoAccountCatalogue()
  const selection = catalogue.resolveByValue(
    { accountSlot: "personal", ...arenaChat, value: "model-y" })
  expect(selection.identity.accountSlot).toBe("personal")
  expect(() => catalogue.resolveByValue(
    { accountSlot: "personal", ...arenaChat, value: "model-not-listed" }))
    .toThrow(/MODEL_NOT_IN_ACCOUNT_CATALOGUE/)
  expect(() => catalogue.resolveByValue({ ...arenaChat, value: "model-y" }))
    .toThrow(/ACCOUNT_SELECTION_REQUIRED/)
  expect(catalogue.list("personal")).toHaveLength(2)
})

// --- Quota/challenge: never silent switch or failover --------------------------

test("every block kind stops and demands an explicit choice; no target account is ever offered", () => {
  const catalogue = twoAccountCatalogue()
  const workId = idOf(catalogue, "work")
  for (const kind of BLOCK_KINDS) {
    const decision = decideBlockedDispatch({ accountSlot: "work", modelId: workId, kind })
    expect(decision.action).toBe("stop")
    expect(decision.automaticRetry).toBe(false)
    expect(decision.accountSwitch).toBe("never-automatic")
    expect(decision.requiresExplicitChoice).toBe(true)
    expect(decision).not.toHaveProperty("targetAccountSlot")
    expect(decision).not.toHaveProperty("fallbackModelId")
    expect(decision.options).toContain("explicit-account-switch-with-checkpoint")
  }
  expect(BLOCK_KINDS).toContain("quota")
  expect(BLOCK_KINDS).toContain("challenge")
  expect(() => decideBlockedDispatch({ accountSlot: "work", modelId: workId, kind: "whatever" }))
    .toThrow(/INVALID_BLOCK_KIND/)
})

test("an account switch exists only as a confirmed, checkpoint-handed-off explicit plan", () => {
  const catalogue = twoAccountCatalogue()
  const from = { accountSlot: "work", modelId: idOf(catalogue, "work") }
  const to = { accountSlot: "personal", modelId: idOf(catalogue, "personal") }
  const checkpointId = "3f6b2c8e-7a1d-4c2b-9e5f-0123456789ab"
  expect(() => planExplicitAccountSwitch({ catalogue, from, to, checkpointId }))
    .toThrow(/EXPLICIT_SWITCH_NOT_CONFIRMED/)
  expect(() => planExplicitAccountSwitch(
    { catalogue, from, to, confirmed: true }))
    .toThrow(/CHECKPOINT_HANDOFF_REQUIRED/)
  expect(() => planExplicitAccountSwitch(
    { catalogue, from, to: from, confirmed: true, checkpointId }))
    .toThrow(/SAME_ACCOUNT_SWITCH/)
  // Target model must be explicitly selected in the target account:
  // work's identity cannot be carried into personal.
  expect(() => planExplicitAccountSwitch({
    catalogue, from, confirmed: true, checkpointId,
    to: { accountSlot: "personal", modelId: from.modelId }
  })).toThrow(/ACCOUNT_MODEL_MISMATCH/)
  // Conversation content never rides the handoff; only the checkpoint.
  expect(() => planExplicitAccountSwitch({
    catalogue, from, to, confirmed: true, checkpointId,
    history: [{ role: "user", content: "secret" }]
  })).toThrow(/HANDOFF_CONTENT_FORBIDDEN/)

  const plan = planExplicitAccountSwitch(
    { catalogue, from, to, confirmed: true, checkpointId, reason: "quota" })
  expect(plan).toMatchObject({
    kind: "explicit-account-switch", automatic: false, checkpointId,
    historyCarried: false, conversationCarried: false, resume: "checkpoint-only"
  })
  expect(plan.from.accountSlot).toBe("work")
  expect(plan.to.accountSlot).toBe("personal")
  expect(plan.to.modelId).toBe(to.modelId)
})

// --- Concurrency and pacing -----------------------------------------------------

function fakeClock(start = 1_000_000) {
  let now = start
  const sleeps = []
  return {
    clock: () => now,
    sleep: async (ms) => { sleeps.push(ms); now += ms },
    advance: (ms) => { now += ms },
    sleeps, now: () => now
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test("different accounts dispatch in parallel; the same account is FIFO-serial", async () => {
  const fake = fakeClock()
  const gate = new AccountDispatchGate(
    { minGapMs: 0, clock: fake.clock, sleep: fake.sleep })
  const started = []
  let releaseWork
  const workGate = new Promise((resolve) => { releaseWork = resolve })
  const workFirst = gate.run({ accountSlot: "work", agentScope: "agent-a" }, async () => {
    started.push("work-1"); await workGate; return "work-1"
  })
  const workSecond = gate.run({ accountSlot: "work", agentScope: "agent-b" }, async () => {
    started.push("work-2"); return "work-2"
  })
  const personal = gate.run({ accountSlot: "personal", agentScope: "agent-a" }, async () => {
    started.push("personal-1"); return "personal-1"
  })
  await tick(); await tick()
  // Personal finished while work-1 still holds its account; work-2
  // (same account, different subagent) has not started out of order.
  expect(await personal).toBe("personal-1")
  expect(started).toEqual(["work-1", "personal-1"])
  releaseWork()
  expect(await workFirst).toBe("work-1")
  expect(await workSecond).toBe("work-2")
  expect(started).toEqual(["work-1", "personal-1", "work-2"])
})

test("same-account subagents stay isolated: one agent's failure neither blocks nor leaks into another", async () => {
  const fake = fakeClock()
  const gate = new AccountDispatchGate(
    { minGapMs: 0, clock: fake.clock, sleep: fake.sleep })
  const failing = gate.run({ accountSlot: "work", agentScope: "agent-a" },
    async () => { throw new Error("BROWSER_RATE_LIMITED") })
  const sibling = gate.run({ accountSlot: "work", agentScope: "agent-b" },
    async () => "sibling-ok")
  const otherAccount = gate.run({ accountSlot: "personal", agentScope: "agent-a" },
    async () => "personal-ok")
  await expect(failing).rejects.toThrow(/BROWSER_RATE_LIMITED/)
  expect(await sibling).toBe("sibling-ok")
  expect(await otherAccount).toBe("personal-ok")
  const snapshot = gate.snapshot()
  // Drained scopes are deleted, not retained at zero: retaining
  // them made the per-account scope bound a lifetime cap.
  expect(snapshot.work.agents).toEqual({})
  expect(snapshot.personal.agents).toEqual({})
  await expect(gate.run({ accountSlot: "work" }, async () => 1))
    .rejects.toThrow(/INVALID_AGENT_SCOPE/)
  await expect(gate.run({ agentScope: "agent-a" }, async () => 1))
    .rejects.toThrow(/INVALID_ACCOUNT_SLOT/)
})

test("pacing is per account: one account's gap and stall quiet never delay another", async () => {
  const fake = fakeClock()
  const gate = new AccountDispatchGate(
    { minGapMs: 2_000, clock: fake.clock, sleep: fake.sleep })
  const starts = []
  const run = (slot) => gate.run({ accountSlot: slot, agentScope: "agent-a" },
    async () => { starts.push([slot, fake.now()]); return slot })
  await run("work")            // t0
  await run("personal")        // same instant: own pacing bucket
  expect(starts[0][1]).toBe(starts[1][1])
  await run("work")            // waits the work gap only
  expect(starts[2][1] - starts[0][1]).toBe(2_000)
  // A challenge on work imposes work-only quiet; personal still runs
  // after only its own (already elapsed) gap.
  const decision = gate.recordBlock("work", "challenge")
  expect(decision.accountSwitch).toBe("never-automatic")
  const before = fake.now()
  await run("personal")
  expect(fake.now() - before).toBeLessThan(5_000)
  const workBefore = fake.now()
  await run("work")
  expect(fake.now() - workBefore).toBeGreaterThanOrEqual(5_000)
  // Explicit handling clears the stall; nothing clears it silently.
  gate.recordBlock("work", "quota")
  gate.recordHandled("work")
  const clearedBefore = fake.now()
  await run("work")
  expect(fake.now() - clearedBefore).toBeLessThan(5_000)
})

test("a full queue refuses only that account", async () => {
  const fake = fakeClock()
  const gate = new AccountDispatchGate(
    { minGapMs: 0, maxQueuePerAccount: 1, clock: fake.clock, sleep: fake.sleep })
  let release
  const hold = new Promise((resolve) => { release = resolve })
  const first = gate.run({ accountSlot: "work", agentScope: "agent-a" },
    async () => { await hold; return 1 })
  await tick()
  await expect(gate.run({ accountSlot: "work", agentScope: "agent-b" },
    async () => 2)).rejects.toThrow(/ACCOUNT_QUEUE_FULL/)
  expect(await gate.run({ accountSlot: "personal", agentScope: "agent-a" },
    async () => 3)).toBe(3)
  release()
  expect(await first).toBe(1)
})

test("a scope naming a different account than the registration slot is refused, not overridden", () => {
  const catalogue = new AccountCatalogue()
  expect(() => catalogue.registerCatalogue("work",
    { ...arenaChat, accountSlot: "personal" }, rows))
    .toThrow(/INVALID_ACCOUNT_SLOT/)
  expect(catalogue.accounts()).toEqual([])
  expect(() => decideBlockedDispatch(
    { accountSlot: "work", modelId: "model-x", kind: "quota" }))
    .toThrow(/ACCOUNT_IDENTITY_REQUIRED/)
})

test("pacing that cannot be satisfied fails closed instead of dispatching early", async () => {
  const fake = fakeClock()
  const gate = new AccountDispatchGate({
    minGapMs: 2_000, clock: fake.clock,
    sleep: async () => {} // broken sleep: time never advances
  })
  await gate.run({ accountSlot: "work", agentScope: "agent-a" }, async () => 1)
  await expect(gate.run({ accountSlot: "work", agentScope: "agent-a" },
    async () => 2)).rejects.toThrow(/ACCOUNT_PACING_UNRESOLVED/)
  // The other account is unaffected by work's pacing failure.
  expect(await gate.run({ accountSlot: "personal", agentScope: "agent-a" },
    async () => 3)).toBe(3)
})
