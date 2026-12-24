// Driver-mediums A5: model-identity row bounds, parsed-row identity
// evidence beyond the UI value alone, and the adjacent sites
// evaluators (bidi label verdict, untrusted field-name echo).
// Pure fixtures only: no browser, no website traffic.
import { test, expect } from "bun:test"
import {
  annotateCatalogueRows, assessCatalogueCompleteness
} from "../../src/browser/model-identity.mjs"
import {
  evaluateArenaCandidateMapping, evaluateArenaSideBySideTurn,
  evaluateCandidateDriverState, evaluateCandidateMapping
} from "../../src/browser/sites.mjs"

const row = (value, name = value, extra = {}) => ({ value, name, ...extra })
const codes = (result) => result.reasons.map((reason) => reason.code)
const many = (count) => Array.from({ length: count }, (_, i) =>
  row(`v${i}`, `Model ${i}`))

test("annotateCatalogueRows refuses past the reviewed catalogue bound", () => {
  expect(annotateCatalogueRows(many(2000))).toHaveLength(2000)
  expect(() => annotateCatalogueRows(many(2001)))
    .toThrow(/INVALID_CATALOGUE_ROWS.*2000/)
  expect(() => annotateCatalogueRows(many(100001)))
    .toThrow(/INVALID_CATALOGUE_ROWS/)
})

test("assessCatalogueCompleteness bounds raw, parsed and second-read rows", () => {
  const one = [row("a", "Alpha")]
  for (const input of [
    { rawRows: many(2001), parsedRows: one, secondReadRows: one },
    { rawRows: one, parsedRows: many(2001), secondReadRows: one },
    { rawRows: one, parsedRows: one, secondReadRows: many(2001) }
  ]) {
    const result = assessCatalogueCompleteness(input)
    expect(result.status).toBe("partial")
    expect(result.complete).toBe(false)
    expect(codes(result)).toContain("catalogue-too-large")
    expect(result.reasons.find(
      (reason) => reason.code === "catalogue-too-large").count).toBe(1)
  }
  // Oversized evidence is refused as incomplete without processing
  // every untrusted row into further reasons.
  const huge = assessCatalogueCompleteness({
    rawRows: one,
    parsedRows: Array.from({ length: 100001 }, (_, i) => row(`ghost${i}`)),
    secondReadRows: one
  })
  expect(codes(huge)).toEqual(["catalogue-too-large"])
  // At the bound a stable catalogue can still be complete.
  const atBound = many(2000)
  expect(assessCatalogueCompleteness({
    rawRows: atBound, parsedRows: atBound, secondReadRows: atBound
  }).complete).toBe(true)
})

test("parsed rows must match the rendered identity they claim, not value alone", () => {
  const rawRows = [row("a", "Alpha")]
  const assess = (parsedRows, raw = rawRows) => assessCatalogueCompleteness({
    rawRows: raw, parsedRows, secondReadRows: raw
  })
  // A different visible name on the same value is a different claim.
  const renamed = assess([row("a", "Beta Totally Different")])
  expect(renamed.status).toBe("partial")
  expect(codes(renamed)).toContain("parsed-row-identity-mismatch")
  // Router/named claims must match the rendered row's kind.
  expect(codes(assess([{ value: "a", name: "Alpha", kind: "router" }])))
    .toContain("parsed-row-identity-mismatch")
  expect(codes(assess([{ value: "a", name: "Alpha", router: true }])))
    .toContain("parsed-row-identity-mismatch")
  const routerRaw = [row("MaxRouter")]
  expect(codes(assess(
    [{ value: "MaxRouter", name: "MaxRouter", kind: "named" }], routerRaw)))
    .toContain("parsed-row-identity-mismatch")
  expect(codes(assess(
    [{ value: "MaxRouter", name: "MaxRouter", orchestratorChosen: false }],
    routerRaw))).toContain("parsed-row-identity-mismatch")
  // A site claim from another catalogue scope is not this evidence.
  expect(codes(assessCatalogueCompleteness({
    site: "arena", rawRows, secondReadRows: rawRows,
    parsedRows: [{ value: "a", name: "Alpha", site: "duckai" }]
  }))).toContain("parsed-row-identity-mismatch")
  // Display-spoofing controls in a claimed name never match cleanly.
  expect(codes(assess([{ value: "a", name: "Alpha\u202e" }])))
    .toContain("parsed-row-identity-mismatch")
  // A malformed value claim is not silently dropped for a name match.
  const malformed = assess([{ value: "", name: "Alpha" }])
  expect(malformed.status).toBe("partial")
  expect(codes(malformed)).toContain("invalid-parsed-rows")
  expect(codes(assess([{ value: "x".repeat(257), name: "Alpha" }])))
    .toContain("invalid-parsed-rows")
  // Claims that carry no name/kind beyond the value, a unique
  // name-only row, and whitespace-equivalent exact names still pass:
  // display truncation happens after assessment, never before it.
  expect(assess([{ value: "a" }]).complete).toBe(true)
  expect(assess([{ name: "Alpha" }]).complete).toBe(true)
  expect(assess([row("a", "  Alpha  ")]).complete).toBe(true)
  expect(assess([row("MaxRouter")], routerRaw).complete).toBe(true)
  // A name matching a locked rendered row is still a locked leak,
  // not an identity mismatch.
  const lockedRaw = [row("a", "Alpha"), row("b", "Beta", { badges: ["Pro"] })]
  const leaked = assess([row("a", "Alpha"), row("b", "Beta")], lockedRaw)
  expect(codes(leaked)).toContain("locked-row-listed")
  expect(codes(leaked)).not.toContain("parsed-row-identity-mismatch")
})

test("side-by-side evaluator returns a verdict on bidi/control labels, never throws", () => {
  const slot = (name, modelLabel, answer) =>
    ({ slot: name, modelLabel, answer, complete: true })
  for (const label of ["Alpha\u202e", "Model\u2066A", "Alpha\nBeta"]) {
    const verdict = evaluateArenaSideBySideTurn({
      slots: [slot("slot-a", label, "one"), slot("slot-b", "Beta", "two")],
      voteRequirement: "not-required"
    })
    expect(verdict.usable).toBe(false)
    expect(verdict.answers).toEqual([])
    expect(verdict.reasons.join(" ")).toContain("display-spoofing")
    expect(verdict.reasons.join(" ")).not.toContain(label)
  }
})

test("sites evaluators never echo untrusted field names", () => {
  const evil = `x\u202eEVIL\nFAKE-LOG ${"y".repeat(500)}`
  const verdicts = [
    evaluateCandidateMapping("g4f",
      { [evil]: 1, evidence: { [evil]: true }, gates: { [evil]: "x" },
        selectors: { [evil]: "#x" }, catalogue: { [evil]: 1 },
        challenge: { [evil]: 1 },
        locators: [{ slot: evil, role: "button", label: "Send",
          scope: "composer form", uniqueness: "unique" }] }).rejected,
    evaluateCandidateDriverState("g4f", { [evil]: 1 }).reasons,
    evaluateArenaCandidateMapping("Chat+Text",
      { evidence: { [evil]: true }, selectors: { [evil]: "#x" } }).rejected
  ]
  for (const lines of verdicts) {
    const joined = lines.join("\n")
    expect(joined).not.toContain("EVIL")
    expect(joined).not.toContain("FAKE-LOG")
    expect(joined).not.toContain("\u202e")
    expect(joined).toContain("withheld")
  }
  // A benign bounded identifier is still named precisely.
  expect(evaluateCandidateMapping("g4f", { signupAttempted: true })
    .rejected.join(" ")).toContain("unknown submission field: signupAttempted")
})
