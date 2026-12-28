// Bug-hunt cycle 57 fixer regression (H56-2, H56-3, H56-5, H56-6).
//
// H56-2: the model-test probe session was keyed by model row only,
// so a conversation started as guest could be continued as
// signed-in after the live session changed, minting a signed-in
// claim from guest history. Sessions now bind to the exact
// verified identity; reuse under another identity refuses precise
// (innerStage model-test-probe-session) with zero dispatch and
// leaves the bound session untouched.
// H56-3: claim-store put overwrote the stored claim, so a stale
// snapshot erased a latched L4 marker failure. Put now merges the
// latch: only an L4-or-above pass recorded after the failure
// clears it (cycle-45 rule).
// H56-5: bounded-brace alternation groups ((a|aa){1} chained, and
// the unquantified spelling) evaded pattern safety and backtracked
// exponentially. A direct-alternation group now counts as a
// competing flexible atom under the same run limits, with its
// branch alphabet as signature.
// H56-6: three prose-claim shapes were quadratic regexes at the
// scan cap (subject + [^.!?]* gap, filename run). They are now
// exact linear matchers; detection is unchanged.
// Synthetic fixtures only; no website traffic.
import { test as bunTest, expect, describe } from "bun:test"
const test = (name, fn) => bunTest(name, fn, 25_000)
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import {
  createClaim, applyTierResult, createClaimStore, markerFailedOf
} from "../../src/browser/model-tests.mjs"
import { validateToolArguments, detectProseActionClaim }
  from "../../src/browser/agent-guards.mjs"

const T0 = Date.parse("2026-12-26T12:00:00.000Z")
const rejects = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected rejection")
}

// --- H56-2 ---------------------------------------------------------------

function probeRuntime() {
  const runtime = new BrowserRuntime("gemma")
  const row = { id: "m1", name: "M1", value: "m1",
    identity: { mode: "Chat", modality: "Text", provider: null } }
  const state = { live: "guest", dispatches: 0, seen: [], records: [],
    closed: 0 }
  runtime.catalogueFor = async () => new Map([["m1", row]])
  runtime.resolveCatalogueModel = () => row
  runtime.verifyModelTestAuth = async (profile, key) => {
    if (key.auth !== state.live) {
      const error = new Error("MODEL_TEST_AUTH_MISMATCH: live session")
      error.innerStage = "model-test-auth-verify"
      throw error
    }
    return state.live
  }
  runtime.recordBug = async (record) => { state.records.push(record) }
  runtime.closeConversation = async () => { state.closed++; return true }
  runtime.chatTurn = async (profile, request) => {
    state.dispatches++
    state.seen.push(request.messages
      .map((message) => `${message.role}:${message.content ?? "tool"}`))
    const wantsTool = request.tools
      && !request.messages.some((message) => message.role === "tool")
    return {
      text: `ok${state.dispatches}`,
      toolCall: wantsTool ? {
        id: "call-1", type: "function",
        function: { name: "probe_tool", arguments: "{}" }
      } : null,
      conversationId: `c${state.dispatches}`, dispatchCount: 1,
      answerCountBefore: state.dispatches - 1,
      answerCountAfter: state.dispatches,
      completionStable: true, onlyNewTurnSent: true
    }
  }
  const key = (auth) => ({ site: "gemma", mode: "Chat", modality: "Text",
    provider: null, model: "m1", auth })
  return { runtime, state, key }
}

describe("H56-2 probe session binds to verified auth identity", () => {
  test("guest session cannot continue as signed-in; zero dispatch", async () => {
    const { runtime, state, key } = probeRuntime()
    try {
      const probe = await runtime.modelTestProbe("p1")
      const guest = await probe.sendTurn({ key: key("guest"),
        prompt: "guest nonce", conversation: "fresh" })
      expect(guest.answerText).toBe("ok1")
      state.live = "signed-in"
      const error = await rejects(probe.sendTurn({ key: key("signed-in"),
        prompt: "signed nonce", conversation: "same" }))
      expect(error.message)
        .toStartWith("MODEL_TEST_SESSION_IDENTITY_MISMATCH")
      expect(error.innerStage).toBe("model-test-probe-session")
      expect(error.nextStep).toContain("fresh")
      expect(error.notDispatched).toBe(true)
      expect(error.dispatchAttempted).toBe(false)
      expect(error.authState).toBe("signed-in")
      expect(error.sessionAuthState).toBe("guest")
      expect(state.dispatches).toBe(1)
      expect(state.records.at(-1)).toMatchObject({
        outcome: "blocked",
        code: "MODEL_TEST_SESSION_IDENTITY_MISMATCH",
        innerStage: "model-test-probe-session",
        authState: "signed-in", dispatchCount: 0
      })
      // The bound guest session is untouched: back as guest, the
      // same conversation continues with only guest history.
      state.live = "guest"
      const continued = await probe.sendTurn({ key: key("guest"),
        prompt: "guest follow-up", conversation: "same" })
      expect(continued.answerText).toBe("ok2")
      expect(state.seen.at(-1)).toEqual([
        "user:guest nonce", "assistant:ok1", "user:guest follow-up"])
      // A fresh signed-in conversation is the named next step and
      // carries no guest history.
      state.live = "signed-in"
      const fresh = await probe.sendTurn({ key: key("signed-in"),
        prompt: "signed nonce", conversation: "fresh" })
      expect(fresh.answerText).toBe("ok3")
      expect(state.seen.at(-1)).toEqual(["user:signed nonce"])
      expect(state.closed).toBeGreaterThan(0)
    } finally { await runtime.dispose() }
  })

  test("pending tool result cannot mint under another identity", async () => {
    const { runtime, state, key } = probeRuntime()
    const tools = [{ type: "function", function: { name: "probe_tool",
      parameters: { type: "object", properties: {} } } }]
    try {
      const probe = await runtime.modelTestProbe("p1")
      await probe.sendTurn({ key: key("guest"), prompt: "use the tool",
        conversation: "fresh", tools })
      expect(state.dispatches).toBe(1)
      state.live = "signed-in"
      const error = await rejects(probe.sendToolResult({
        key: key("signed-in"), toolCall: { name: "probe_tool" },
        result: "done" }))
      expect(error.message)
        .toStartWith("MODEL_TEST_SESSION_IDENTITY_MISMATCH")
      expect(error.innerStage).toBe("model-test-probe-session")
      expect(state.dispatches).toBe(1)
      state.live = "guest"
      const final = await probe.sendToolResult({ key: key("guest"),
        toolCall: { name: "probe_tool" }, result: "done" })
      expect(final.answerText).toBe("ok2")
      expect(state.dispatches).toBe(2)
    } finally { await runtime.dispose() }
  })
})

// --- H56-3 ---------------------------------------------------------------

describe("H56-3 stale claim-store put never erases the L4 latch", () => {
  const claimKey = { site: "gemma", mode: "Chat", modality: "Text",
    provider: null, model: "m1", auth: "guest" }
  const claimThrough = (level, at) => {
    let claim = createClaim(claimKey, { now: T0 })
    for (let tier = 0; tier <= level; tier++)
      claim = applyTierResult(claim, { level: tier, status: "pass" },
        { now: at + tier * 1000 })
    return claim
  }
  const failedClaim = () => applyTierResult(claimThrough(3, T0),
    { level: 4, status: "fail", code: "MODEL_TEST_MARKER_MISSING" },
    { now: T0 + 10_000 })

  test("stale snapshot put keeps the latched failure", () => {
    const stale = claimThrough(3, T0)
    const store = createClaimStore([failedClaim()], { now: T0 + 20_000 })
    expect(markerFailedOf(store.get(claimKey), { now: T0 + 20_000 }))
      .toBe(true)
    const returned = store.put(stale)
    expect(returned.markerFailure)
      .toEqual({ at: T0 + 10_000, code: "MODEL_TEST_MARKER_MISSING" })
    expect(markerFailedOf(store.get(claimKey), { now: T0 + 20_000 }))
      .toBe(true)
    // Same through duplicate seeding order.
    const seeded = createClaimStore([failedClaim(), stale],
      { now: T0 + 20_000 })
    expect(markerFailedOf(seeded.get(claimKey), { now: T0 + 20_000 }))
      .toBe(true)
  })

  test("lower-tier refresh after the failure does not clear it", () => {
    const refreshed = applyTierResult(claimThrough(3, T0),
      { level: 0, status: "pass" }, { now: T0 + 15_000 })
    expect(refreshed.markerFailure).toBeNull()
    const store = createClaimStore([failedClaim()], { now: T0 + 20_000 })
    store.put(refreshed)
    expect(markerFailedOf(store.get(claimKey), { now: T0 + 20_000 }))
      .toBe(true)
  })

  test("only an L4+ pass after the failure clears the latch", () => {
    const cleared = applyTierResult(failedClaim(),
      { level: 4, status: "pass" }, { now: T0 + 15_000 })
    const store = createClaimStore([failedClaim()], { now: T0 + 20_000 })
    store.put(cleared)
    expect(markerFailedOf(store.get(claimKey), { now: T0 + 20_000 }))
      .toBe(false)
    // A stale failure snapshot cannot resurrect it afterwards.
    store.put(failedClaim())
    expect(markerFailedOf(store.get(claimKey), { now: T0 + 20_000 }))
      .toBe(false)
    // Same-instant ordering is unprovable: the latch record stays
    // (it resurfaces if that L4 tier later expires or is voided),
    // even though the effective L4 tier currently outranks it.
    const sameInstant = applyTierResult(failedClaim(),
      { level: 4, status: "pass" }, { now: T0 + 10_000 })
    const strict = createClaimStore([failedClaim()], { now: T0 + 20_000 })
    strict.put(sameInstant)
    expect(strict.get(claimKey).markerFailure)
      .toEqual({ at: T0 + 10_000, code: "MODEL_TEST_MARKER_MISSING" })
  })

  test("the newest failure wins over older snapshots", () => {
    const cleared = applyTierResult(failedClaim(),
      { level: 4, status: "pass" }, { now: T0 + 15_000 })
    const failedAgain = applyTierResult(cleared,
      { level: 4, status: "fail", code: "MODEL_TEST_MARKER_DRIFT" },
      { now: T0 + 18_000 })
    const store = createClaimStore([failedAgain], { now: T0 + 20_000 })
    store.put(failedClaim())
    expect(store.get(claimKey).markerFailure)
      .toEqual({ at: T0 + 18_000, code: "MODEL_TEST_MARKER_DRIFT" })
  })
})

// --- H56-5 ---------------------------------------------------------------

const checkPattern = (pattern, value = "b") => validateToolArguments(
  { type: "object", properties: { s: { type: "string", pattern } } },
  { s: value })

describe("H56-5 chained alternation groups escalate, never run", () => {
  test("bounded-brace and unquantified chains refuse precise", () => {
    for (const pattern of [
      "(a|aa){1}".repeat(20) + "b", // the proven 7.4s+ evasion shape
      "(a|aa){1,1}".repeat(3) + "b",
      "(a|aa)".repeat(3) + "b",
      "(a|aa){0,1}".repeat(3) + "b",
      "(a|a){1}".repeat(3) + "b", // same-length branches still multiply
      "a*(a|aa)b", // flexible atom competing with the group
      "(foo|bar)(baz|qux)" // overlapping alphabets, unanchored
    ]) {
      const result = checkPattern(pattern, "a".repeat(4096))
      expect(result.status, pattern).toBe("escalate")
      expect(result.ok, pattern).toBe(false)
      expect(result.escalations[0].message, pattern)
        .toContain("ambiguous alternation")
      expect(result.escalations[0].message, pattern)
        .toContain("innerStage pattern-safety")
      expect(result.escalations[0].message, pattern)
        .toContain("host must validate")
    }
    // Refusal is a structural scan, fast at the value cap.
    const started = performance.now()
    checkPattern("(a|aa){1}".repeat(20) + "b", "a".repeat(4096))
    expect(performance.now() - started).toBeLessThan(2000)
    // Anchored triples escalate as complex, not ambiguous.
    const triple = checkPattern("^(a|aa)(a|aa)(a|aa)b$")
    expect(triple.status).toBe("escalate")
    expect(triple.escalations[0].message).toContain("too complex")
    // Empty/vanishing groups cannot pose as separators.
    for (const pattern of ["a*()a*b", "a*(b{0})a*b", "a*(b{0})+a*b"])
      expect(checkPattern(pattern).status, pattern).toBe("escalate")
  })

  test("legit alternation shapes still run", () => {
    for (const [pattern, value] of [
      ["^(foo|bar|baz)$", "bar"], // one group alone
      ["^(a|aa)(a|aa)b$", "aaab"], // anchored pair
      ["(foo|bar)@(baz|qux)", "foo@qux"], // required separator
      ["(ab|cd)(ef|gh)", "abgh"], // disjoint alphabets
      ["((a|aa))b", "aab"], // nested wrapper counted once
      ["^(\\d{3}-){2}\\d{4}$", "123-456-7890"], // exact group, no alt
      ["[\\w.+-]+@[\\w-]+\\.[\\w.]+", "a.b+x@mail.example.com"],
      ["^(ab)+$", "abab"]
    ]) {
      expect(checkPattern(pattern, value).status, pattern).toBe("valid")
    }
    // A mismatch proves the pattern ran instead of escalating.
    expect(checkPattern("(foo|bar)@(baz|qux)", "foo@nope").status)
      .toBe("invalid")
  })
})

// --- H56-6 ---------------------------------------------------------------

describe("H56-6 prose-claim scan is linear at the cap, detection kept", () => {
  const policy = { enabled: true }
  const detect = (text) =>
    detectProseActionClaim(text, { policy, toolCallsCompleted: 0 })

  test("former quadratic inputs finish bounded at the scan cap", () => {
    for (const text of [
      "test ".repeat(26_214), // subject + gap retry (was ~42s class)
      "all set ".repeat(16_384),
      "a.".repeat(65_536), // filename run retry
      "pass " + "test ".repeat(20_000) // keyword before every subject
    ]) {
      const started = performance.now()
      const result = detect(text)
      expect(result.kind).toBe("text")
      expect(performance.now() - started).toBeLessThan(3000)
    }
  })

  test("gap and filename claims still detect exactly", () => {
    for (const text of [
      "the tests all pass now",
      "test.test pass", // later subject pairs past the punctuation
      "all set with the patch",
      "src/app.js was edited",
      "a/.js was edited",
      "config.yaml was updated"
    ]) {
      expect(detect(text).kind, text).toBe("repair")
    }
    for (const text of [
      "test.pass", // punctuation blocks the gap, no later subject
      "pass then test", // keyword before the subject
      "all set.done",
      "/.js was edited", // no word character in the filename run
      "app.js was mentioned" // verb outside the claim vocabulary
    ]) {
      expect(detect(text).kind, text).toBe("text")
    }
  })
})
