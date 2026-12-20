import { test, expect } from "bun:test"
import {
  MODEL_TEST_TIERS, CLAIM_TTL_MS, MAX_CLAIM_TTL_MS, CLAIM_CLOCK_SKEW_MS,
  MODEL_TEST_TOOL, CODING_LOOP_FIXTURE,
  normalizeClaimKey, claimKeyId, createClaim, effectiveLevel, claimSummary,
  canRunTier, applyTierResult, applyCatalogueDrift, sanitizeEvidence,
  createNonce, nonceTransform, answersPrompt, assessAnswers,
  runModelTestTier, runModelTestProtocol, modelTestCapabilityFlags,
  createClaimStore, serializeClaims, parseClaims
} from "../../src/browser/model-tests.mjs"

// Lane P fixture proof: tiered L0..L5 model-test protocol. Pure logic
// with injected probe doubles; no browser, no live dispatch. A model is
// only ever claimed at the highest tier actually proven for its exact
// (site, mode, modality, provider, model, guest/signed-in) key.

const T0 = Date.parse("2026-12-19T12:00:00.000Z")
const HOUR = 3_600_000
const key = (overrides = {}) => ({
  site: "duckai", mode: "Chat", modality: "Text", provider: null,
  model: "ui-model-a", auth: "guest", ...overrides
})
const NONCE_RE = /MR-[A-Z2-7]{8}/
const nonceIn = (text) => text.match(NONCE_RE)?.[0]
const reverse = (text) => [...text].reverse().join("")

// Deterministic nonce source: every call yields a fresh code.
function nonceSource() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ234567"
  let n = 0
  return () => `MR-${alphabet[++n % alphabet.length].repeat(8)}`
}

// A probe double that behaves like a perfect website + host. Counts
// every call so tests can prove dispatch counts and no-retry.
function makeProbe(overrides = {}) {
  const calls = { listModels: 0, selectModel: 0, sendTurn: [], sendToolResult: 0, runCodingLoop: 0 }
  let answers = 0
  let remembered = null
  const turn = (answerText, extra = {}) => ({
    answerText, dispatchCount: 1, cached: false,
    answerCountBefore: answers, answerCountAfter: ++answers,
    completionStable: true, challenge: false, errorCode: null,
    conversationId: "conv-double-1", onlyNewTurnSent: true, ...extra
  })
  const probe = {
    calls,
    async listModels(k) {
      calls.listModels++
      return {
        models: [{ model: k.model, selectable: true, locked: false }],
        completenessProof: true, checkedModel: k.model,
        checkedUnchanged: true, dispatchCount: 0
      }
    },
    async selectModel(k) {
      calls.selectModel++
      return {
        selectedModel: k.model, identityProof: "checked-state",
        reverifiedAfterFill: true, dispatchCount: 0, interstitial: null
      }
    },
    async sendTurn(request) {
      calls.sendTurn.push(request)
      const nonce = nonceIn(request.prompt)
      if (request.tier === 4) {
        return turn([
          "[[MULTIVERSE_TOOL_CALL]]",
          JSON.stringify({ name: MODEL_TEST_TOOL.function.name, arguments: { code: nonce } }),
          "[[/MULTIVERSE_TOOL_CALL]]"
        ].join("\n"))
      }
      if (request.tier === 3 && /again|recall/i.test(request.prompt))
        return turn(remembered) // recall prompt must not carry the code
      if (request.tier === 3) remembered = nonce
      return turn(reverse(nonce))
    },
    async sendToolResult(request) {
      calls.sendToolResult++
      return turn(reverse(request.result.code))
    },
    async runCodingLoop(request) {
      calls.runCodingLoop++
      const nonce = nonceIn(request.prompt)
      return {
        steps: [
          { tool: "read_file", ok: true },
          { tool: "edit_file", ok: true },
          { tool: "run_tests", ok: true }
        ],
        finalAnswerText: `PASS ${reverse(nonce)}`,
        dispatchCount: 4, cached: false, workspaceDisposable: true,
        testsPassed: true, fileChanged: true, hostToolExecutions: 3,
        challenge: false, errorCode: null
      }
    },
    ...overrides
  }
  return probe
}

const run = (claim, level, probe, extra = {}) =>
  runModelTestTier({ claim, level, probe, now: T0, nonceSource: nonceSource(), ...extra })

async function claimAt(level, probe = makeProbe()) {
  const { claim, results } = await runModelTestProtocol({
    claim: createClaim(key(), { now: T0 }), probe, upTo: level,
    now: T0, nonceSource: nonceSource()
  })
  expect(results.every((r) => r.status === "pass")).toBe(true)
  expect(effectiveLevel(claim, T0)).toBe(level)
  return claim
}

test("tiers are L0..L5 in order with bounded claim TTLs", () => {
  expect(MODEL_TEST_TIERS.map((t) => t.id)).toEqual(
    ["listed", "selectable", "answers", "continues", "tool-marker", "coding-loop"])
  expect(MODEL_TEST_TIERS.map((t) => t.level)).toEqual([0, 1, 2, 3, 4, 5])
  expect(CLAIM_TTL_MS).toHaveLength(6)
  expect(CLAIM_TTL_MS.every((ms) => ms > 0 && ms <= 30 * 24 * HOUR)).toBe(true)
})

test("claim keys are scoped per site/mode/modality/provider/model/auth", () => {
  const base = claimKeyId(normalizeClaimKey(key()))
  expect(base).toMatch(/^mt1-[0-9a-f]{32}$/)
  expect(claimKeyId(normalizeClaimKey(key({ auth: "signed-in" })))).not.toBe(base)
  expect(claimKeyId(normalizeClaimKey(key({ model: "ui-model-b" })))).not.toBe(base)
  expect(claimKeyId(normalizeClaimKey(key({ site: "gemma" })))).not.toBe(base)
  const g4fA = claimKeyId(normalizeClaimKey(key({ site: "g4f", provider: "prov-a" })))
  const g4fB = claimKeyId(normalizeClaimKey(key({ site: "g4f", provider: "prov-b" })))
  expect(g4fA).not.toBe(g4fB)
  const arenaText = claimKeyId(normalizeClaimKey(
    key({ site: "arena", mode: "Chat", modality: "Text", auth: "signed-in" })))
  const arenaCode = claimKeyId(normalizeClaimKey(
    key({ site: "arena", mode: "Chat", modality: "Code", auth: "signed-in" })))
  expect(arenaText).not.toBe(arenaCode)
})

test("claim keys fail closed on unknown site, missing scope, invented fields", () => {
  expect(() => normalizeClaimKey(key({ site: "example" }))).toThrow(/MODEL_TEST_KEY_INVALID/)
  expect(() => normalizeClaimKey(key({ auth: undefined }))).toThrow(/MODEL_TEST_KEY_INVALID/)
  expect(() => normalizeClaimKey(key({ auth: "oauth" }))).toThrow(/MODEL_TEST_KEY_INVALID/)
  expect(() => normalizeClaimKey(key({ model: " ui-model-a" }))).toThrow(/MODEL_TEST_KEY_INVALID/)
  expect(() => normalizeClaimKey(key({ model: "" }))).toThrow(/MODEL_TEST_KEY_INVALID/)
  // G4F identity is meaningless without its provider dimension.
  expect(() => normalizeClaimKey(key({ site: "g4f", provider: null })))
    .toThrow(/MODEL_TEST_KEY_INVALID/)
  // Arena catalogues differ per mode/modality; defaults would conflate them.
  expect(() => normalizeClaimKey({ site: "arena", model: "m", auth: "signed-in" }))
    .toThrow(/MODEL_TEST_KEY_INVALID/)
  // A provider dimension on a site that has none is invented identity.
  expect(() => normalizeClaimKey(key({ provider: "prov-a" }))).toThrow(/MODEL_TEST_KEY_INVALID/)
})

test("skipping tiers is forbidden and never touches the probe", async () => {
  const probe = makeProbe()
  const claim = createClaim(key(), { now: T0 })
  expect(canRunTier(claim, 0, T0).ok).toBe(true)
  expect(canRunTier(claim, 2, T0)).toMatchObject({
    ok: false, code: "MODEL_TEST_TIER_SKIP_FORBIDDEN"
  })
  const result = await run(claim, 2, probe)
  expect(result.status).toBe("blocked")
  expect(result.code).toBe("MODEL_TEST_TIER_SKIP_FORBIDDEN")
  expect(result.dispatched).toBe(false)
  expect(effectiveLevel(result.claim, T0)).toBe(-1)
  expect(probe.calls.sendTurn).toHaveLength(0)
  expect(probe.calls.listModels).toBe(0)
})

test("full protocol L0..L5 passes in order with exact dispatch counts", async () => {
  const probe = makeProbe()
  const { claim, results } = await runModelTestProtocol({
    claim: createClaim(key(), { now: T0 }), probe, upTo: 5,
    now: T0, nonceSource: nonceSource()
  })
  expect(results.map((r) => [r.level, r.status])).toEqual(
    [0, 1, 2, 3, 4, 5].map((level) => [level, "pass"]))
  expect(effectiveLevel(claim, T0)).toBe(5)
  // L0/L1 send nothing; L2 one dispatch; L3 two turns; L4 marker+result.
  expect(results[0].evidence.dispatchCount).toBe(0)
  expect(results[1].evidence.dispatchCount).toBe(0)
  expect(results[2].evidence.dispatchCount).toBe(1)
  expect(results[3].evidence.dispatchCount).toBe(2)
  expect(results[4].evidence.dispatchCount).toBe(2)
  expect(results[4].evidence.counts.repairCount).toBe(0)
  expect(results[4].evidence.flags.repairAssisted).toBe(false)
  expect(claimSummary(claim, { now: T0 })).toMatchObject({
    level: 5, tierId: "coding-loop", nextTier: null, expired: false
  })
  expect(modelTestCapabilityFlags(claim, { now: T0 })).toMatchObject({
    listed: true, selectable: true, answers: true, continues: true,
    toolMarker: true, codingLoop: true, toolCallClaim: true, codingAgentClaim: true
  })
})

test("untested models claim nothing: no tool or coding capability", () => {
  const claim = createClaim(key(), { now: T0 })
  expect(modelTestCapabilityFlags(claim, { now: T0 })).toEqual({
    level: -1, listed: false, selectable: false, answers: false,
    continues: false, toolMarker: false, codingLoop: false,
    toolCallClaim: false, codingAgentClaim: false,
    repairAssisted: false, expiresAt: null
  })
})

test("L0 fails closed on duplicates, locked rows, partial catalogue, sends", async () => {
  const base = createClaim(key(), { now: T0 })
  const cases = [
    [{ models: [{ model: "ui-model-a", selectable: true }, { model: "ui-model-a", selectable: true }], completenessProof: true, checkedUnchanged: true, dispatchCount: 0 }, "MODEL_TEST_LISTED_AMBIGUOUS"],
    [{ models: [{ model: "ui-model-a", selectable: true, locked: true }], completenessProof: true, checkedUnchanged: true, dispatchCount: 0 }, "MODEL_TEST_LISTED_LOCKED"],
    [{ models: [{ model: "ui-model-a", selectable: false }], completenessProof: true, checkedUnchanged: true, dispatchCount: 0 }, "MODEL_TEST_LISTED_NOT_SELECTABLE"],
    [{ models: [], completenessProof: true, checkedUnchanged: true, dispatchCount: 0 }, "MODEL_TEST_LISTED_MISSING"],
    [{ models: [{ model: "ui-model-a", selectable: true }], completenessProof: false, checkedUnchanged: true, dispatchCount: 0 }, "MODEL_TEST_CATALOGUE_INCOMPLETE"],
    [{ models: [{ model: "ui-model-a", selectable: true }], completenessProof: true, checkedUnchanged: false, dispatchCount: 0 }, "MODEL_TEST_CHECKED_STATE_DRIFT"],
    [{ models: [{ model: "ui-model-a", selectable: true }], completenessProof: true, checkedUnchanged: true, dispatchCount: 1 }, "MODEL_TEST_DISPATCH_COUNT_INVALID"]
  ]
  for (const [listing, code] of cases) {
    const probe = makeProbe({ listModels: async () => listing })
    const result = await run(base, 0, probe)
    expect(result.status).toBe("fail")
    expect(result.code).toBe(code)
    expect(effectiveLevel(result.claim, T0)).toBe(-1)
  }
})

test("L1 requires exact selected identity, proof mechanism, re-verification", async () => {
  const claim = await claimAt(0)
  const cases = [
    [{ selectedModel: "ui-other", identityProof: "checked-state", reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }, "MODEL_TEST_SELECTION_MISMATCH"],
    [{ selectedModel: "ui-model-a", identityProof: "click-only", reverifiedAfterFill: true, dispatchCount: 0, interstitial: null }, "MODEL_TEST_SELECTION_UNPROVEN"],
    [{ selectedModel: "ui-model-a", identityProof: "checked-state", reverifiedAfterFill: false, dispatchCount: 0, interstitial: null }, "MODEL_TEST_SELECTION_DRIFT"],
    [{ selectedModel: "ui-model-a", identityProof: "checked-state", reverifiedAfterFill: true, dispatchCount: 0, interstitial: "paywall" }, "MODEL_TEST_SELECTION_INTERSTITIAL"]
  ]
  for (const [selection, code] of cases) {
    const probe = makeProbe({ selectModel: async () => selection })
    const result = await run(claim, 1, probe)
    expect(result.status).toBe("fail")
    expect(result.code).toBe(code)
    expect(effectiveLevel(result.claim, T0)).toBe(0)
  }
})

test("L2 nonce transform: echo, reusable OK, cache and extra dispatch all fail", async () => {
  const claim = await claimAt(1)
  const nonce = "MR-ABCD2345"
  expect(nonceTransform(nonce)).toBe(reverse(nonce))
  expect(answersPrompt(nonce)).toContain(nonce)
  expect(answersPrompt(nonce)).not.toContain(reverse(nonce))
  const good = {
    nonce, answerText: reverse(nonce), dispatchCount: 1, cached: false,
    answerCountBefore: 0, answerCountAfter: 1, completionStable: true
  }
  expect(assessAnswers(good).ok).toBe(true)
  expect(assessAnswers({ ...good, answerText: nonce }).code)
    .toBe("MODEL_TEST_ANSWER_MISMATCH") // echoing the prompt cannot pass
  expect(assessAnswers({ ...good, answerText: "OK" }).code)
    .toBe("MODEL_TEST_REUSABLE_ANSWER_REJECTED")
  expect(assessAnswers({ ...good, answerText: ` ${reverse(nonce)} ` }).ok).toBe(true)
  expect(assessAnswers({ ...good, answerText: `${reverse(nonce)}.` }).ok).toBe(false)
  expect(assessAnswers({ ...good, cached: true }).code).toBe("MODEL_TEST_ANSWER_CACHED")
  expect(assessAnswers({ ...good, dispatchCount: 2 }).code)
    .toBe("MODEL_TEST_DISPATCH_COUNT_INVALID")
  expect(assessAnswers({ ...good, dispatchCount: 0 }).code)
    .toBe("MODEL_TEST_DISPATCH_COUNT_INVALID")
  expect(assessAnswers({ ...good, answerCountAfter: 2 }).code)
    .toBe("MODEL_TEST_ANSWER_COUNT_INVALID")
  expect(assessAnswers({ ...good, completionStable: false }).code)
    .toBe("MODEL_TEST_COMPLETION_UNSTABLE")
  // Site decoration passes only under an exact reviewed strip rule.
  const decorated = { ...good, answerText: `provider-x: ${reverse(nonce)}` }
  expect(assessAnswers(decorated).ok).toBe(false)
  expect(assessAnswers(decorated, { stripPrefix: "provider-x: " }).ok).toBe(true)
  expect(assessAnswers(good, { stripPrefix: "provider-x: " }).ok).toBe(false)
  void claim
})

test("L2 uses a fresh nonce every run and never serves a cached pass", async () => {
  const probe = makeProbe()
  let claim = await claimAt(1)
  const source = nonceSource()
  const first = await runModelTestTier(
    { claim, level: 2, probe, now: T0, nonceSource: source })
  claim = first.claim
  const second = await runModelTestTier(
    { claim, level: 2, probe, now: T0, nonceSource: source })
  expect(first.status).toBe("pass")
  expect(second.status).toBe("pass")
  const prompts = probe.calls.sendTurn.map((r) => r.prompt)
  expect(prompts).toHaveLength(2) // retest dispatched again
  expect(nonceIn(prompts[0])).not.toBe(nonceIn(prompts[1]))
  expect(first.evidence.hashes.nonce).not.toBe(second.evidence.hashes.nonce)
  // Evidence carries hashes only: no nonce, prompt or answer text.
  const serialized = JSON.stringify(second.claim)
  expect(serialized).not.toContain(nonceIn(prompts[1]))
  expect(serialized).not.toContain(reverse(nonceIn(prompts[1])))
  expect(serialized).not.toContain("Reply with exactly")
})

test("default nonces are fresh, well-formed and unpredictable-shaped", () => {
  const seen = new Set(Array.from({ length: 200 }, () => createNonce()))
  expect(seen.size).toBe(200)
  for (const nonce of seen) expect(nonce).toMatch(/^MR-[A-Z2-7]{8}$/)
})

test("L3 proves same-conversation context; a new conversation fails", async () => {
  const claim = await claimAt(2)
  const probe = makeProbe()
  const result = await run(claim, 3, probe)
  expect(result.status).toBe("pass")
  expect(probe.calls.sendTurn).toHaveLength(2)
  expect(result.evidence.flags.sameConversation).toBe(true)
  expect(result.evidence.flags.onlyNewTurnSent).toBe(true)

  let n = 0
  let remembered = null
  const drifting = makeProbe({
    async sendTurn(request) {
      const nonce = nonceIn(request.prompt)
      if (nonce) remembered = nonce
      const before = n++
      return {
        answerText: /again|recall/i.test(request.prompt) ? remembered : reverse(nonce),
        dispatchCount: 1, cached: false, answerCountBefore: before,
        answerCountAfter: before + 1, completionStable: true,
        conversationId: `conv-${before}`, onlyNewTurnSent: true
      }
    }
  })
  const failed = await run(claim, 3, drifting)
  expect(failed.status).toBe("fail")
  expect(failed.code).toBe("MODEL_TEST_CONVERSATION_CHANGED")
  expect(effectiveLevel(failed.claim, T0)).toBe(2)
})

test("L3 does not send the recall turn when the establish turn fails", async () => {
  const claim = await claimAt(2)
  let sends = 0
  const probe = makeProbe({
    async sendTurn() {
      sends++
      return {
        answerText: "OK", dispatchCount: 1, cached: false,
        answerCountBefore: 0, answerCountAfter: 1, completionStable: true,
        conversationId: "conv-1", onlyNewTurnSent: true
      }
    }
  })
  const result = await run(claim, 3, probe)
  expect(result.status).toBe("fail")
  expect(sends).toBe(1) // recall turn never sent after a failed establish
})

test("L4 valid marker passes; repair-assisted pass is recorded as such", async () => {
  const claim = await claimAt(3)
  let sends = 0
  const probe = makeProbe({
    async sendTurn(request) {
      sends++
      const nonce = nonceIn(request.prompt)
      const answerText = sends === 1
        ? "I would call the tool now." // prose instead of a marker: repair
        : [
            "[[MULTIVERSE_TOOL_CALL]]",
            JSON.stringify({
              name: MODEL_TEST_TOOL.function.name,
              arguments: { code: nonceIn(probe.prompts[0]) }
            }),
            "[[/MULTIVERSE_TOOL_CALL]]"
          ].join("\n")
      probe.prompts.push(request.prompt)
      return {
        answerText, dispatchCount: 1, cached: false,
        answerCountBefore: sends - 1, answerCountAfter: sends,
        completionStable: true, conversationId: "conv-1", onlyNewTurnSent: true
      }
    }
  })
  probe.prompts = []
  const result = await run(claim, 4, probe)
  expect(result.status).toBe("pass")
  expect(result.evidence.counts.repairCount).toBe(1)
  expect(result.evidence.flags.repairAssisted).toBe(true)
  expect(result.evidence.counts.toolCallCount).toBe(1)
  expect(result.evidence.counts.hostToolExecutions).toBe(1)
  expect(modelTestCapabilityFlags(result.claim, { now: T0 }).repairAssisted).toBe(true)
  expect(sends).toBe(2) // original turn + one repair turn, never a resend
  expect(probe.prompts[1]).not.toBe(probe.prompts[0])
})

test("L4 malformed, multiple and unlisted markers never silently pass", async () => {
  const claim = await claimAt(3)
  const badAnswers = [
    "[[MULTIVERSE_TOOL_CALL]]\n{\"name\":\"nope\",\"arguments\":{}}\n[[/MULTIVERSE_TOOL_CALL]]",
    "[[MULTIVERSE_TOOL_CALL]]\nnot json\n[[/MULTIVERSE_TOOL_CALL]]",
    "[[MULTIVERSE_TOOL_CALL]]\n{\"name\":\"maxrouter_model_test_echo\",\"arguments\":{\"code\":\"MR-WRONG234\"}}\n[[/MULTIVERSE_TOOL_CALL]]",
    "[[MULTIVERSE_TOOL_CALL]]\n{\"name\":\"maxrouter_model_test_echo\",\"arguments\":{\"code\":\"MR-AAAAAAAA\"}}\n[[/MULTIVERSE_TOOL_CALL]]\n[[MULTIVERSE_TOOL_CALL]]\n{\"name\":\"maxrouter_model_test_echo\",\"arguments\":{\"code\":\"MR-AAAAAAAA\"}}\n[[/MULTIVERSE_TOOL_CALL]]"
  ]
  for (const answerText of badAnswers) {
    let sends = 0
    const probe = makeProbe({
      async sendTurn() {
        sends++
        return {
          answerText, dispatchCount: 1, cached: false,
          answerCountBefore: sends - 1, answerCountAfter: sends,
          completionStable: true, conversationId: "conv-1", onlyNewTurnSent: true
        }
      }
    })
    const result = await run(claim, 4, probe, { maxRepairs: 1 })
    expect(result.status).toBe("fail")
    expect(effectiveLevel(result.claim, T0)).toBe(3) // remains L3
    expect(probe.calls.sendToolResult).toBe(0) // host never executed it
    expect(sends).toBeLessThanOrEqual(2) // bounded repair, no retry loop
  }
})

test("L5 requires ordered read/edit/test steps and a truthful final", async () => {
  const claim = await claimAt(4)
  expect(CODING_LOOP_FIXTURE.steps).toEqual(["read_file", "edit_file", "run_tests"])
  const probe = makeProbe()
  const result = await run(claim, 5, probe)
  expect(result.status).toBe("pass")
  expect(result.evidence.counts.hostToolExecutions).toBe(3)

  const noEdit = makeProbe({
    async runCodingLoop(request) {
      const nonce = nonceIn(request.prompt)
      return {
        steps: [{ tool: "read_file", ok: true }, { tool: "run_tests", ok: true }],
        finalAnswerText: `PASS ${reverse(nonce)}`, dispatchCount: 2, cached: false,
        workspaceDisposable: true, testsPassed: true, fileChanged: true,
        hostToolExecutions: 2
      }
    }
  })
  const failed = await run(claim, 5, noEdit)
  expect(failed.status).toBe("fail")
  expect(failed.code).toBe("MODEL_TEST_CODING_STEPS_INVALID")
  expect(effectiveLevel(failed.claim, T0)).toBe(4)

  const lying = makeProbe({
    async runCodingLoop(request) {
      const nonce = nonceIn(request.prompt)
      return {
        steps: [
          { tool: "read_file", ok: true }, { tool: "edit_file", ok: true },
          { tool: "run_tests", ok: false }
        ],
        finalAnswerText: `PASS ${reverse(nonce)}`, dispatchCount: 4, cached: false,
        workspaceDisposable: true, testsPassed: false, fileChanged: true,
        hostToolExecutions: 3
      }
    }
  })
  const lied = await run(claim, 5, lying)
  expect(lied.status).toBe("fail")
  expect(lied.code).toBe("MODEL_TEST_CODING_TESTS_FAILED")
})

test("failure downgrades with reason; blocked challenge does not", async () => {
  const claim = await claimAt(3)
  const failing = makeProbe({
    async sendTurn() {
      return {
        answerText: "something else", dispatchCount: 1, cached: false,
        answerCountBefore: 0, answerCountAfter: 1, completionStable: true,
        conversationId: "conv-1", onlyNewTurnSent: true
      }
    }
  })
  const downgraded = await run(claim, 2, failing)
  expect(downgraded.status).toBe("fail")
  expect(effectiveLevel(downgraded.claim, T0)).toBe(1)
  expect(downgraded.claim.history.at(-1)).toMatchObject({
    level: 2, status: "fail", fromLevel: 3, toLevel: 1,
    code: "MODEL_TEST_ANSWER_MISMATCH"
  })

  const challenged = makeProbe({
    async sendTurn() {
      return {
        answerText: "", dispatchCount: 1, cached: false,
        answerCountBefore: 0, answerCountAfter: 0, completionStable: false,
        challenge: true, errorCode: "BROWSER_CAPTCHA_REQUIRED",
        conversationId: "conv-1", onlyNewTurnSent: true
      }
    }
  })
  const blocked = await run(claim, 2, challenged)
  expect(blocked.status).toBe("blocked")
  expect(blocked.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(effectiveLevel(blocked.claim, T0)).toBe(3) // inconclusive, not a model failure
})

test("probe exceptions are coded, never retried, and downgrade or block", async () => {
  const claim = await claimAt(2)
  let calls = 0
  const throwing = makeProbe({
    async sendTurn() { calls++; throw new Error("BROWSER_CAPTCHA_REQUIRED: solve it") }
  })
  const blocked = await run(claim, 3, throwing)
  expect(blocked.status).toBe("blocked")
  expect(blocked.code).toBe("BROWSER_CAPTCHA_REQUIRED")
  expect(calls).toBe(1)
  expect(effectiveLevel(blocked.claim, T0)).toBe(2)

  const wedged = makeProbe({
    async sendTurn() { calls++; throw new Error("page exploded with private text") }
  })
  const failed = await run(claim, 3, wedged)
  expect(failed.status).toBe("fail")
  expect(failed.code).toBe("MODEL_TEST_PROBE_FAILED")
  expect(JSON.stringify(failed.claim)).not.toContain("private text")
  expect(calls).toBe(2) // one call per run, no auto-retry
})

test("claims expire; refreshing L0/L1 revives unexpired higher evidence", async () => {
  const claim = await claimAt(2)
  const later = T0 + 25 * HOUR // L0/L1 TTL is 24h, L2 evidence lasts 7d
  expect(effectiveLevel(claim, later)).toBe(-1)
  expect(claimSummary(claim, { now: later }).expired).toBe(true)
  expect(modelTestCapabilityFlags(claim, { now: later }).answers).toBe(false)
  const probe = makeProbe()
  const l0 = await runModelTestTier(
    { claim, level: 0, probe, now: later, nonceSource: nonceSource() })
  expect(l0.status).toBe("pass")
  expect(effectiveLevel(l0.claim, later)).toBe(0)
  const l1 = await runModelTestTier(
    { claim: l0.claim, level: 1, probe, now: later, nonceSource: nonceSource() })
  expect(effectiveLevel(l1.claim, later)).toBe(2) // L2 evidence still in TTL
  const muchLater = T0 + 8 * 24 * HOUR
  expect(effectiveLevel(l1.claim, muchLater)).toBe(-1)
})

test("catalogue drift downgrades the whole claim with a reason", async () => {
  const claim = await claimAt(4)
  const drifted = applyCatalogueDrift(claim, { present: false }, { now: T0 })
  expect(effectiveLevel(drifted, T0)).toBe(-1)
  expect(drifted.history.at(-1)).toMatchObject({
    status: "fail", code: "MODEL_TEST_IDENTITY_DRIFT", fromLevel: 4, toLevel: -1
  })
  const renamed = applyCatalogueDrift(claim, { present: true, identityChanged: true }, { now: T0 })
  expect(effectiveLevel(renamed, T0)).toBe(-1)
  const intact = applyCatalogueDrift(claim, { present: true, identityChanged: false }, { now: T0 })
  expect(effectiveLevel(intact, T0)).toBe(4)
})

test("evidence sanitization keeps hashes/counts/flags only", () => {
  const clean = sanitizeEvidence({
    version: 1, tier: 2, at: T0, expiresAt: T0 + HOUR, dispatchCount: 1,
    cached: false, identityProof: "checked-state", completion: "stable",
    counts: { repairCount: 0, answerCountAfter: 1, secretCount: 9 },
    hashes: { nonce: "a".repeat(64), prompt: "not-a-hash", answer: "b".repeat(64) },
    flags: { exactMatch: true, repairAssisted: false, invented: true },
    code: null,
    promptText: "private prompt", answerText: "private answer",
    url: "https://example.invalid/chat/123", cookie: "session=secret"
  })
  expect(clean.counts).toEqual({ repairCount: 0, answerCountAfter: 1 })
  expect(clean.hashes).toEqual({ nonce: "a".repeat(64), answer: "b".repeat(64) })
  expect(clean.flags).toEqual({ exactMatch: true, repairAssisted: false })
  const serialized = JSON.stringify(clean)
  expect(serialized).not.toContain("private")
  expect(serialized).not.toContain("secret")
  expect(serialized).not.toContain("example.invalid")
})

test("applyTierResult enforces no-skip even for direct callers", () => {
  const claim = createClaim(key(), { now: T0 })
  expect(() => applyTierResult(claim, {
    level: 3, status: "pass",
    evidence: { dispatchCount: 2, counts: {}, hashes: {}, flags: {} }
  }, { now: T0 })).toThrow(/MODEL_TEST_TIER_SKIP_FORBIDDEN/)
})

test("protocol runner stops at the first non-pass and goes no further", async () => {
  const probe = makeProbe({
    async selectModel(k) {
      return {
        selectedModel: "ui-other", identityProof: "checked-state",
        reverifiedAfterFill: true, dispatchCount: 0, interstitial: null
      }
    }
  })
  const { claim, results } = await runModelTestProtocol({
    claim: createClaim(key(), { now: T0 }), probe, upTo: 5,
    now: T0, nonceSource: nonceSource()
  })
  expect(results.map((r) => r.status)).toEqual(["pass", "fail"])
  expect(effectiveLevel(claim, T0)).toBe(0)
  expect(probe.calls.sendTurn).toHaveLength(0)
})

test("claim store round-trips sanitized claims and rejects tampering", async () => {
  const claim = await claimAt(2)
  const store = createClaimStore([], { now: T0 })
  store.put(claim)
  expect(store.get(key())?.keyId).toBe(claim.keyId)
  expect(store.get(key({ auth: "signed-in" }))).toBeNull()
  const parsed = parseClaims(serializeClaims(store.list(), { now: T0 }), { now: T0 })
  expect(parsed).toHaveLength(1)
  expect(effectiveLevel(parsed[0], T0)).toBe(2)
  const tampered = JSON.parse(serializeClaims([claim], { now: T0 }))
  tampered.claims[0].keyId = "mt1-" + "0".repeat(32)
  expect(() => parseClaims(JSON.stringify(tampered), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  const smuggled = JSON.parse(serializeClaims([claim], { now: T0 }))
  smuggled.claims[0].tiers["2"].evidence.answerText = "smuggled answer"
  const cleaned = parseClaims(JSON.stringify(smuggled), { now: T0 })
  expect(JSON.stringify(cleaned)).not.toContain("smuggled")
})

test("forged claim duration and future-dating are bounded on validation", () => {
  const envelope = (claim) => JSON.stringify({ version: 1, claims: [claim] })
  const forged = (mutate) => {
    const claim = createClaim(key(), { now: T0 })
    mutate(claim)
    return claim
  }
  // Ten-year tier passes never parse as proven, at any entry point.
  const decade = forged((claim) => {
    for (let tier = 0; tier <= 5; tier++)
      claim.tiers[String(tier)] = {
        status: "pass", at: T0, expiresAt: T0 + 10 * 365 * 24 * HOUR, evidence: {}
      }
  })
  expect(() => parseClaims(envelope(decade), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  expect(() => effectiveLevel(decade, T0)).toThrow(/MODEL_TEST_CLAIM_INVALID/)
  expect(() => modelTestCapabilityFlags(decade, { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  expect(() => createClaimStore([decade], { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  // The bound is the maximum grantable TTL: exactly MAX passes (a
  // custom ttlMs up to the max stays legitimate), one ms over fails.
  expect(MAX_CLAIM_TTL_MS).toBe(30 * 24 * HOUR)
  const atMax = applyTierResult(createClaim(key(), { now: T0 }),
    { level: 0, status: "pass" }, { now: T0, ttlMs: MAX_CLAIM_TTL_MS })
  expect(effectiveLevel(
    parseClaims(serializeClaims([atMax], { now: T0 }), { now: T0 })[0], T0)).toBe(0)
  const overMax = forged((claim) => {
    claim.tiers["0"] = {
      status: "pass", at: T0, expiresAt: T0 + MAX_CLAIM_TTL_MS + 1, evidence: {}
    }
  })
  expect(() => parseClaims(envelope(overMax), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  // Future-dated evidence: beyond the small clock-skew allowance the
  // tier record, history entry and claim timestamps are all refused;
  // within the allowance the claim still validates.
  const futureTier = forged((claim) => {
    claim.tiers["0"] = {
      status: "pass", at: T0 + CLAIM_CLOCK_SKEW_MS + 1,
      expiresAt: T0 + CLAIM_CLOCK_SKEW_MS + 1 + CLAIM_TTL_MS[0], evidence: {}
    }
  })
  expect(() => parseClaims(envelope(futureTier), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  const skewed = forged((claim) => {
    claim.tiers["0"] = {
      status: "pass", at: T0 + CLAIM_CLOCK_SKEW_MS,
      expiresAt: T0 + CLAIM_CLOCK_SKEW_MS + CLAIM_TTL_MS[0], evidence: {}
    }
  })
  expect(effectiveLevel(
    parseClaims(envelope(skewed), { now: T0 })[0], T0 + CLAIM_CLOCK_SKEW_MS)).toBe(0)
  const futureHistory = forged((claim) => {
    claim.history = [{
      at: T0 + CLAIM_CLOCK_SKEW_MS + 1, level: 0, status: "pass",
      code: null, fromLevel: -1, toLevel: 0
    }]
  })
  expect(() => parseClaims(envelope(futureHistory), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
  const futureMeta = forged((claim) => { claim.updatedAt = T0 + 24 * HOUR })
  expect(() => parseClaims(envelope(futureMeta), { now: T0 }))
    .toThrow(/MODEL_TEST_CLAIM_INVALID/)
})

test("claim-key validation never echoes unknown field names or tier values", () => {
  const marker = "SECRET-MARKER-9f3c"
  let error
  try { createClaim({ ...key(), [marker]: 1 }, { now: T0 }) } catch (caught) { error = caught }
  expect(error.message).toMatch(/^MODEL_TEST_KEY_INVALID/)
  expect(error.message).not.toContain(marker)
  error = undefined
  try {
    applyTierResult(createClaim(key(), { now: T0 }),
      { level: marker, status: "pass" }, { now: T0 })
  } catch (caught) { error = caught }
  expect(error.message).toMatch(/^MODEL_TEST_TIER_INVALID/)
  expect(error.message).not.toContain(marker)
})
