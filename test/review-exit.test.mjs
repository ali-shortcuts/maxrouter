import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { reviewFailed, markReviewFailure } from "../scripts/review-exit.mjs"

// Regression (hunter lane, CI truth): the opt-in review scripts recorded
// failures in their report and exited 0, so CI went green on a failed
// review. markReviewFailure must make every recorded failure non-zero
// while a genuinely successful review stays zero.

test("recorded report errors fail the review", () => {
  expect(reviewFailed({ error: "BROWSER_CHALLENGE_STOP" })).toBe(true)
  expect(reviewFailed({ startupStatus: "BROWSER_EXECUTABLE_MISSING" })).toBe(true)
  expect(reviewFailed({ stage: "cache-not-verified" })).toBe(true)
  expect(reviewFailed(null)).toBe(true)
  expect(reviewFailed({ sites: [] })).toBe(true)
})

test("per-site failures fail; recognised successes pass", () => {
  expect(reviewFailed({ sites: [{ id: "duckai", error: "BROWSER_UI_TIMEOUT" }] })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "g4f", status: "possible-challenge-stop" }] })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "g4f", status: "skipped-prior-429-no-retry" }] })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "duckai", stage: "duck-no-confirmed-reply-no-retry" }] })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "arena", status: "arena-surface-review-finished-read-only",
    arenaSurfaces: [{ id: "direct", status: "http-access-denied-or-error" }] }] })).toBe(true)
  // Unknown statuses fail closed until classified deliberately.
  expect(reviewFailed({ sites: [{ id: "duckai", status: "some-new-state" }] })).toBe(true)
  expect(reviewFailed({ sites: [
    { id: "duckai", status: "expected-text-observed-not-full-acceptance" },
    { id: "gemma", stage: "runtime-two-turn-flow-completed" },
    { id: "arena", status: "arena-surface-review-finished-read-only",
      arenaSurfaces: [{ id: "direct", status: "public-surface-controls-collected-not-chat-verified" }] },
  ] })).toBe(false)
  expect(reviewFailed({ stage: "two-turn-runtime-flow-completed" })).toBe(false)
})

test("incomplete report shapes fail closed, never green", () => {
  expect(reviewFailed({})).toBe(true)
  expect(reviewFailed({ sites: [{ id: "duckai" }] })).toBe(true)
  expect(reviewFailed({ stage: "launch" })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "duckai", stage: "catalogue" }] })).toBe(true)
  expect(reviewFailed({ status: "some-new-state" })).toBe(true)
})

test("markReviewFailure sets exitCode only on failure", () => {
  const before = process.exitCode
  try {
    process.exitCode = undefined
    expect(markReviewFailure({ stage: "preparation-complete-no-dispatch" })).toBe(false)
    expect(process.exitCode).toBeUndefined()
    expect(markReviewFailure({ error: "GEMMA_BRIDGE_REVIEW_FAILED" })).toBe(true)
    expect(process.exitCode).toBe(1)
  } finally { process.exitCode = before ?? 0 }
})

const REVIEW_SCRIPTS = [
  "review-access-gates.mjs", "review-duckai-diagnostic.mjs",
  "review-duckai-ui.mjs", "review-gemma-bridge.mjs",
  "review-gemma-second-model.mjs", "review-guest-dom.mjs",
  "review-live-flow.mjs", "review-public-ui.mjs",
]

test("every review script marks its report failure before exiting", () => {
  for (const name of REVIEW_SCRIPTS) {
    const source = readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8")
    expect(source).toContain('from "./review-exit.mjs"')
    expect(source).toContain("markReviewFailure(report)")
  }
})

test("review scripts without opt-in exit non-zero, never green", () => {
  for (const name of REVIEW_SCRIPTS) {
    const env = { ...process.env }
    delete env.CI
    for (const key of Object.keys(env))
      if (key.startsWith("MAXROUTER_") && key.endsWith("_REVIEW")) delete env[key]
    delete env.MAXROUTER_NEW_LIVE_FLOW
    delete env.MAXROUTER_DUCK_DIAGNOSTIC
    const run = spawnSync(process.execPath,
      [fileURLToPath(new URL(`../scripts/${name}`, import.meta.url))],
      { env, encoding: "utf8", timeout: 30_000 })
    expect(run.status).not.toBe(0)
  }
}, 120_000)
