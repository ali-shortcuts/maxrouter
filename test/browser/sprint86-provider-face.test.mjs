// Sprint 86 provider-guards lane, provider face regressions:
// C36-12 redacted guard paths, H78-16 scopeless id bound.
// (Imports provider.mjs like the other provider tests; needs the
// installed dependency tree.)
import { test, expect } from "bun:test"
import {
  sanitizedGuardState, modelRecords
} from "../../src/browser/provider.mjs"

test("C36-12 redacted guard path notes cross the provider face", () => {
  const state = sanitizedGuardState({ guardEscalations: [
    { code: "BROWSER_TOOL_SCHEMA_SHALLOW_GAP", keyword: "pattern",
      path: "$.[redacted]" }] })
  expect(state.guardEscalations).toHaveLength(1)
  expect(state.guardEscalations[0].path).toBe("$.[redacted]")
})

test("H78-16 scopeless catalogue id is bounded, no newline forgery", () => {
  const records = modelRecords(new Map([
    ["a", { id: `evil\nid${"x".repeat(100_000)}`, name: "Model" }],
    ["b", { id: "plain-model", name: "Plain" }]
  ]), "duckai")
  expect(Object.keys(records)).toEqual(["plain-model"])
})

