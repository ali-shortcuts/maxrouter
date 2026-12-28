// Bug-hunt cycle 54 fixer B regression (H53-2).
//
// H53-2: patternIsSafe allowed two competing flexible quantifiers
// as "quadratic", but that bound only holds start-anchored.
// Unanchored, the engine retries the partition at every start
// position, so a*a*b against a 4096-char model-supplied value
// backtracks cubically and does not finish in 60s in Node, hanging
// guard validation synchronously. An unanchored alternative may
// now carry at most one competing flexible quantifier; the shape
// escalates with the exact code/path/innerStage/next step instead
// of running. Anchored pairs, disjoint alphabets, required
// separators and single quantifiers still run, as do the common
// email/id/date shapes. Synthetic fixtures only.
import { describe, expect, test } from "bun:test"
import { validateToolArguments }
  from "../../src/browser/agent-guards.mjs"

const check = (pattern, value, options) => validateToolArguments(
  { type: "object",
    properties: { s: { type: "string", pattern } } },
  { s: value }, options)

describe("H53-2 unanchored competing quantifiers escalate", () => {
  test("two competing flexible quantifiers without ^ never run", () => {
    for (const pattern of [
      "a*a*b", "a*a*b$", // a trailing $ anchors no start
      ".*.*b", "[a-z]*[a-z]*b", "\\w*\\w*b", "a+a+b", "a?a*b",
      "a{0,100}a{0,100}b", "[^b]*[^b]*b",
      "[a-z]*[0-9]*[a-z]*b", // optional disjoint middle matches empty
      "x|a*a*b", "^a*a*b|a*a*c", // one unanchored branch is enough
      "(?:a*a*b)", "(a*|b)a*b", "a*(a*b)", // group/alternation merges
      "(?:^a)?a*a*b", // skippable anchored group searches unanchored
      "(?i:a*)A*b", "xa*a*b", "\\ba*a*b", "foo.*bar.*baz",
      ".*@.*", "\\s*\\S+\\s*b"
    ]) {
      const result = check(pattern, "a".repeat(4096))
      expect(result.status, pattern).toBe("escalate")
      expect(result.ok, pattern).toBe(false)
      expect(result.escalations, pattern).toEqual([
        expect.objectContaining({
          code: "BROWSER_TOOL_SCHEMA_KEYWORD_ESCALATED",
          keyword: "pattern", path: "$.s"
        })])
      expect(result.escalations[0].message, pattern)
        .toContain("without a start anchor (^)")
      expect(result.escalations[0].message, pattern)
        .toContain("innerStage pattern-safety")
      expect(result.escalations[0].message, pattern)
        .toContain("host must validate")
    }
    // Strict routes read the same unproven pattern as invalid.
    expect(check("a*a*b", "aaab", { onUnsupported: "repair" }).status)
      .toBe("invalid")
  })

  test("the evil pattern is refused fast at the value cap", () => {
    const started = performance.now()
    const result = check("a*a*b", "a".repeat(4096))
    expect(result.status).toBe("escalate")
    // Running it would take over a minute in Node; escalation is
    // a structural scan of the 256-char-capped pattern only.
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test("anchored triples still escalate as complex, not unanchored", () => {
    for (const pattern of ["^a*a*a*b$", "^a*(a*a*b)$"]) {
      const result = check(pattern, "a".repeat(64))
      expect(result.status, pattern).toBe("escalate")
      expect(result.escalations[0].message, pattern)
        .toContain("too complex")
      expect(result.escalations[0].message, pattern)
        .not.toContain("without a start anchor")
    }
  })
})

describe("H53-2 legit patterns still run", () => {
  test("anchored pairs and anchored branches validate", () => {
    for (const [pattern, value] of [
      ["^a*a*b$", "aaab"],
      ["^a*a*b", "aaab"], // start anchor alone bounds the search
      ["^a*a*b$|^a*a*c$", "aaac"],
      ["(?:^a*a*b$)|(?:^a*a*c$)", "aaac"],
      ["^(?:a*a*b|a*a*c)$", "aaac"],
      ["(?m:^a*a*b$)", "aaab"],
      ["(?:^)a*a*b", "aaab"],
      ["(?i:^a*a*b$)", "AAAB"],
      ["^[a-z]*[0-9]*[a-z]*$", "abc123def"]
    ]) {
      expect(check(pattern, value).status, pattern).toBe("valid")
    }
  })

  test("disjoint, separator-broken and single-quantifier shapes run", () => {
    for (const [pattern, value] of [
      ["[a-z]*[0-9]*", "abc123"], // disjoint alphabets
      ["[a-z]+[0-9]+[a-z]+", "abc123def"], // required disjoint middle
      ["\\w+\\s+\\w+", "hi there"],
      ["[0-9]*\\.[0-9]*", "12.34"], // required separator
      ["a*b", "aaab"], // single flexible quantifier
      ["[a-z]+", "abc"],
      ["colou?r", "color"],
      ["https?://\\S+", "https://x.co"],
      ["[a-z][a-z0-9-]*", "abc-1"]
    ]) {
      expect(check(pattern, value).status, pattern).toBe("valid")
    }
  })

  test("common email/id/date/version shapes run anchored or not", () => {
    for (const [pattern, value] of [
      ["^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", "a@b.co"],
      ["^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$",
        "a.b@mail.example.com"],
      ["[\\w.+-]+@[\\w-]+\\.[\\w.]+", "a.b+x@mail.example.com"],
      ["^[a-z][a-z0-9-]*$", "abc-1"],
      ["^\\d{4}-\\d{2}-\\d{2}$", "2026-12-25"],
      ["\\d{4}-\\d{2}-\\d{2}", "2026-12-25"],
      ["^\\d+\\.\\d+\\.\\d+$", "1.20.3"],
      ["\\d+\\.\\d+\\.\\d+", "1.20.3"],
      ["^(\\d{3}-){2}\\d{4}$", "123-456-7890"],
      ["\\d{3}-\\d{3}-\\d{4}", "123-456-7890"],
      ["^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        "123e4567-e89b-42d3-a456-426614174000"],
      ["^\\+?[0-9 ()-]{7,20}$", "+1 (555) 010-2030"],
      ["^(ab)+$", "abab"],
      ["^(foo|bar|baz)$", "bar"]
    ]) {
      expect(check(pattern, value).status, pattern).toBe("valid")
    }
    // A mismatch under a legit pattern is invalid, proving the
    // pattern actually ran instead of escalating.
    expect(check("[a-z]+", "123").status).toBe("invalid")
    expect(check("^a*a*b$", "aaa").status).toBe("invalid")
    expect(check("\\d{4}-\\d{2}-\\d{2}", "no date here").status)
      .toBe("invalid")
  })
})
