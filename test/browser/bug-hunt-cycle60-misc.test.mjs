// Bug hunt cycle 60 (fixer MISC lane): H59-7 compaction dropped
// recent unsummarized messages while verify returned true; H59-9
// catalogue completeness accepted a router+named contradiction;
// H59-10 Windows ACL trust failed open on missing/duplicate rules
// evidence; H59-11 checkpoint answer-hash tail truncated/absent
// was accepted. All fail closed now with exact codes/reasons.
// Fixture evidence only; no website traffic, no live claim.
import { describe, expect, test } from "bun:test"
import { planCompaction, verifyCompaction }
  from "../../src/browser/compaction.mjs"
import { assessCatalogueCompleteness }
  from "../../src/browser/model-identity.mjs"
import { classifyWindowsAcl, windowsAclIssues, windowsAclProbeSummary }
  from "../../src/browser/local-text.mjs"
import { buildCheckpoint, validateCheckpoint, checkpointIntegrity,
  MAX_ANSWER_HASHES } from "../../src/browser/checkpoint.mjs"
import { createHash } from "node:crypto"

const hash = (text) => createHash("sha256").update(text).digest("hex")
const caught = (fn) => {
  try { fn() } catch (error) { return error }
  throw new Error("expected a throw")
}

describe("H59-7 compaction never drops recent unsummarized messages", () => {
  const messages = [{ role: "system", content: "SYS" }]
  for (let i = 0; i < 10; i++)
    messages.push({ role: i % 2 ? "assistant" : "user",
      content: `OLD-${i} ${"x".repeat(200)}` })
  messages.push(
    { role: "user", content: `RECENT-A ${"y".repeat(2000)}` },
    { role: "assistant", content: `RECENT-B ${"y".repeat(2000)}` },
    { role: "user", content: "FINAL" })
  const summary = "Summary of OLD messages only."

  test("bounds that only fit by shrinking the recent tail refuse precise", () => {
    const error = caught(() => planCompaction(messages, {
      summary, force: true, keepRecentMessages: 3, minRecentMessages: 1,
      bounds: { maxMessages: 200, maxTranscriptBytes: 3000,
        maxBridgeBodyBytes: 100000 }
    }))
    expect(error.code).toBe("BROWSER_COMPACTION_INSUFFICIENT")
    expect(error.innerStage).toBe("compaction-plan-recent-tail")
    expect(error.nextStep).toContain("keepRecentMessages")
    expect(error.message).toContain("recent unsummarized")
  })

  test("explicit smaller tail with a wider summary keeps exactly that tail", () => {
    const plan = planCompaction(messages, {
      summary, force: true, keepRecentMessages: 1, minRecentMessages: 1,
      bounds: { maxMessages: 200, maxTranscriptBytes: 3000,
        maxBridgeBodyBytes: 100000 }
    })
    expect(plan.keptIndices).toEqual([0, messages.length - 1])
    expect(plan.compactedMessages.at(-1).content).toBe("FINAL")
    expect(verifyCompaction({ originalMessages: messages,
      compactedMessages: plan.compactedMessages,
      record: plan.record, summary })).toBe(true)
  })

  test("fitting plan retains the full keepRecent tail verbatim", () => {
    const plan = planCompaction(messages, {
      summary, force: true, keepRecentMessages: 3, minRecentMessages: 1 })
    expect(plan.keptIndices).toEqual([0, 11, 12, 13])
    expect(JSON.stringify(plan.compactedMessages)).toContain("RECENT-A")
    expect(JSON.stringify(plan.compactedMessages)).toContain("RECENT-B")
  })
})

describe("H59-9 catalogue completeness refuses router+named contradiction", () => {
  test("same value rendered router and named is partial, never complete", () => {
    const raw = [{ value: "v1", name: "Model One", router: true },
      { value: "v1", name: "Model One" }]
    const verdict = assessCatalogueCompleteness({ rawRows: raw,
      parsedRows: [{ value: "v1", name: "Model One", kind: "named" }],
      secondReadRows: raw, allowExactDuplicates: true, site: "duckai" })
    expect(verdict.complete).toBe(false)
    expect(verdict.status).toBe("partial")
    expect(verdict.reasons.map((r) => r.code))
      .toContain("duplicate-value-conflict")
    expect(verdict.reasons.map((r) => r.code))
      .toContain("parsed-row-identity-mismatch")
    expect(verdict.counts.conflictingDuplicates).toBe(1)
    expect(verdict.routerIndexes).toEqual([])
  })

  test("one row with contradictory explicit claims fails closed", () => {
    const raw = [{ value: "v1", name: "Model One",
      kind: "named", router: true }]
    const verdict = assessCatalogueCompleteness({ rawRows: raw,
      parsedRows: [{ value: "v1", name: "Model One", kind: "router" }],
      secondReadRows: raw, site: "duckai" })
    expect(verdict.complete).toBe(false)
    expect(verdict.reasons.map((r) => r.code))
      .toContain("duplicate-value-conflict")
  })

  test("kind flip between reads is unstable, not complete", () => {
    const first = [{ value: "v1", name: "Model One", router: true }]
    const second = [{ value: "v1", name: "Model One" }]
    const verdict = assessCatalogueCompleteness({ rawRows: first,
      parsedRows: [{ value: "v1", name: "Model One", kind: "router" }],
      secondReadRows: second, site: "duckai" })
    expect(verdict.complete).toBe(false)
    expect(verdict.reasons.map((r) => r.code)).toContain("unstable-reads")
  })

  test("consistent router and named rows still complete", () => {
    const raw = [{ value: "auto", name: "Auto Router", router: true },
      { value: "v1", name: "Model One", kind: "named", router: false }]
    const verdict = assessCatalogueCompleteness({ rawRows: raw,
      parsedRows: [{ value: "auto", name: "Auto Router", kind: "router" },
        { value: "v1", name: "Model One", kind: "named" }],
      secondReadRows: raw, site: "duckai" })
    expect(verdict.complete).toBe(true)
    expect(verdict.routerIndexes).toEqual([0])
  })
})

describe("H59-10 Windows ACL trust fails closed on missing/duplicate evidence", () => {
  const me = "S-1-5-21-1000"
  const path = "C:\\x\\a.exe"
  const everyoneWrite = { sid: "S-1-1-0", type: "Allow",
    rights: "Write", propagation: "None" }

  test("missing rules field is acl-unverified; explicit null stays clean", () => {
    const missing = windowsAclIssues([path], { platform: "win32",
      runImpl: () => [{ path, me, owner: me }] })
    expect(missing.get(path)).toEqual(["acl-unverified"])
    expect(windowsAclProbeSummary().missingRulesEntries).toBe(1)
    const explicitNull = windowsAclIssues([path], { platform: "win32",
      runImpl: () => [{ path, me, owner: me, rules: null }] })
    expect(explicitNull.get(path)).toEqual([])
    expect(classifyWindowsAcl({ ownerSid: me, currentUserSid: me }))
      .toEqual(["acl-unverified"])
    expect(classifyWindowsAcl(
      { ownerSid: me, currentUserSid: me, rules: null })).toEqual([])
  })

  test("duplicate clean entry never overwrites a proven grant", () => {
    const issues = windowsAclIssues([path], { platform: "win32",
      runImpl: () => [
        { path, me, owner: me, rules: [everyoneWrite] },
        { path, me, owner: me, rules: [] }] })
    expect(issues.get(path)).toContain("acl-writable-by-others")
    expect(issues.get(path)).toContain("acl-unverified")
    expect(windowsAclProbeSummary().duplicateEntries).toBe(1)
    const reversed = windowsAclIssues([path], { platform: "win32",
      runImpl: () => [
        { path, me, owner: me, rules: [] },
        { path, me, owner: me, rules: [everyoneWrite] }] })
    expect(reversed.get(path)).toContain("acl-writable-by-others")
    expect(reversed.get(path)).toContain("acl-unverified")
    const errorTwin = windowsAclIssues([path], { platform: "win32",
      runImpl: () => [
        { path, me, owner: me, rules: [] },
        { path, error: true, errorStage: "rules" }] })
    expect(errorTwin.get(path)).toEqual(["acl-unverified"])
  })

  test("malformed rule evidence is unverified, known read rights stay clean", () => {
    const base = { ownerSid: me, currentUserSid: me }
    expect(classifyWindowsAcl({ ...base, rules: [{}] }))
      .toEqual(["acl-unverified"])
    expect(classifyWindowsAcl({ ...base, rules: [
      { sid: "S-1-1-0", type: "Allow", rights: "Frobnicate",
        propagation: "None" }] })).toEqual(["acl-unverified"])
    expect(classifyWindowsAcl({ ...base, rules: [
      { sid: "S-1-1-0", type: "Allow",
        rights: "ReadAndExecute, Synchronize", propagation: "None" }] }))
      .toEqual([])
    expect(classifyWindowsAcl({ ...base, rules: [
      { sid: "S-1-1-0", type: "Deny", rights: "Write",
        propagation: "None" }] })).toEqual([])
  })
})

describe("H59-11 checkpoint answer-hash tail must be exact", () => {
  const build = (answerCount, answerHashes) => buildCheckpoint({
    siteId: "duckai", profileId: "p", conversationKey: "c", agent: "a",
    modelId: "m", messageKeys: [], answerCount, answerHashes })

  test("absent and truncated tails are refused with exact stage", () => {
    for (const [count, hashes] of [[200, []], [3, [hash("a")]],
      [1, [hash("a"), hash("b")]]]) {
      const error = caught(() => build(count, hashes))
      expect(error.checkpointCode).toBe("BROWSER_CHECKPOINT_INVALID")
      expect(error.innerStage).toBe("checkpoint-validate-answer-tail")
      expect(error.nextStep).toContain("do not resume")
      expect(error.message).toContain(`answerCount=${count}`)
    }
  })

  test("exact tails validate: empty, short and bounded-full", () => {
    expect(build(0, []).history.answerHashes).toEqual([])
    expect(build(2, [hash("a"), hash("b")]).history.answerCount).toBe(2)
    const full = Array.from({ length: MAX_ANSWER_HASHES },
      (_, i) => hash(`answer-${i}`))
    expect(build(200, full).history.answerHashes).toHaveLength(128)
    // More hashes than the bound slice to the exact bounded tail.
    const many = Array.from({ length: 200 }, (_, i) => hash(`a-${i}`))
    expect(build(200, many).history.answerHashes)
      .toEqual(many.slice(-MAX_ANSWER_HASHES))
  })

  test("tampered stored tail fails validation even with recomputed integrity", () => {
    const checkpoint = build(2, [hash("a"), hash("b")])
    const tampered = JSON.parse(JSON.stringify(checkpoint))
    tampered.history.answerHashes = [hash("a")]
    tampered.integrity = checkpointIntegrity(tampered)
    const error = caught(() => validateCheckpoint(tampered))
    expect(error.checkpointCode).toBe("BROWSER_CHECKPOINT_INVALID")
    expect(error.innerStage).toBe("checkpoint-validate-answer-tail")
  })
})
