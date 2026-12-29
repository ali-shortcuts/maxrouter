// Bug-hunt cycle 22, fixer A: CI-truth findings H21-1/H21-2/H21-3
// from the cycle 21 hunter slice (tests/CI/scripts/docs/release).
//
// H21-1: review-exit ignored uncertainDispatch / turnUncertain and
// let any unknown stage pass green, so a live review whose send may
// or may not have landed exited 0. Uncertain dispatch and unknown
// or nonterminal stages now fail closed with exact why/where/next.
// H21-2: the docs gate missed three committed-documentation truth
// tests, so a docs-only PR could drift them unchecked.
// H21-3: the bun Chromium-fixture tests could silently skip in the
// browser CI job (missing browser = green job). The job now runs a
// require-chromium preflight and fails on any fixture skip; local
// runs without the env flag are unaffected.
import { test, expect } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  reviewFailed, reviewFailureReasons, markReviewFailure,
} from "../../scripts/review-exit.mjs"
import { checkChromiumFixture } from "../../scripts/require-chromium.mjs"

const readText = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
    .replace(/\r\n/g, "\n")

test("H21-1 uncertain dispatch never passes, whatever stage followed", () => {
  // Arena access-gate shape: send click threw, stage still recorded
  // as the reviewed-send terminal stage.
  const arena = { sites: [{ id: "arena",
    stage: "arena-single-reviewed-send-no-retry",
    uncertainDispatch: true }] }
  expect(reviewFailed(arena)).toBe(true)
  const [reason] = reviewFailureReasons(arena)
  expect(reason).toContain("where=site:arena")
  expect(reason).toContain("why=uncertain-dispatch")
  expect(reason).toContain("flag=uncertainDispatch")
  expect(reason).toContain("next=do not retry")
  // Gemma second-model shape: turn still uncertain at a pass stage.
  expect(reviewFailed({ stage: "second-model-guest-flow-passed",
    secondModelGuestFlowPassed: true, turnUncertain: true })).toBe(true)
  // Uncertain flag nested in an Arena surface row also fails.
  expect(reviewFailed({ sites: [{ id: "arena",
    status: "arena-surface-review-finished-read-only",
    arenaSurfaces: [{ id: "direct",
      status: "public-surface-controls-collected-not-chat-verified",
      uncertainDispatch: true }] }] })).toBe(true)
  // A cleared flag (false) is not a failure.
  expect(reviewFailed({ stage: "second-model-guest-flow-passed",
    secondModelGuestFlowPassed: true, turnUncertain: false })).toBe(false)
})

test("H21-1 unknown and nonterminal stages fail closed", () => {
  expect(reviewFailed({ stage: "totally-new-mystery" })).toBe(true)
  expect(reviewFailed({ sites: [{ id: "duckai",
    stage: "totally-new-mystery" }] })).toBe(true)
  const [reason] = reviewFailureReasons({ stage: "totally-new-mystery" })
  expect(reason).toContain("why=unrecognized-or-nonterminal-stage")
  expect(reason).toContain("stage=totally-new-mystery")
  expect(reason).toContain("next=")
  // In-progress and failure stages are not terminal successes.
  for (const stage of ["launch", "catalogue", "first-turn",
    "single-new-scenario", "checked-current-model", "empty-new-chat",
    "cache-not-verified", "no-confirmed-reply-no-retry",
    "redirected-access-stop", "duck-no-confirmed-reply-no-retry"])
    expect(reviewFailed({ stage })).toBe(true)
  // A success status does not launder an unknown stage on the row.
  expect(reviewFailed({ sites: [{ id: "g4f",
    status: "expected-text-observed-not-full-acceptance",
    stage: "totally-new-mystery" }] })).toBe(true)
  // Contradictory pass flag and stage fail closed.
  expect(reviewFailed({ stage: "second-model-guest-flow-passed",
    secondModelGuestFlowPassed: false })).toBe(true)
})

test("H21-1 every recognised terminal stage still passes", () => {
  for (const stage of [
    "askai-hero-form-observed-not-submitted",
    "arena-composer-filled-not-submitted",
    "arena-single-reviewed-send-no-retry",
    "infinall-public-login-only-no-account",
    "selected-model-preparation-no-dispatch",
    "expected-text-observed-not-runtime-acceptance",
    "catalogue-current-choice-new-chat-no-dispatch",
    "preparation-complete-no-dispatch",
    "two-turn-runtime-flow-completed",
    "second-model-guest-flow-passed",
    "duck-expected-text-observed-not-runtime-acceptance",
    "runtime-preparation-complete-no-dispatch",
    "runtime-two-turn-flow-completed",
  ]) {
    expect(reviewFailed({ stage })).toBe(false)
    expect(reviewFailed({ sites: [{ id: "site", stage }] })).toBe(false)
  }
})

test("H21-1 markReviewFailure logs why/where/next and sets exitCode", () => {
  const before = process.exitCode
  const lines = []
  const original = console.error
  console.error = (...args) => lines.push(args.join(" "))
  try {
    process.exitCode = undefined
    expect(markReviewFailure({ sites: [{ id: "arena",
      stage: "arena-single-reviewed-send-no-retry",
      uncertainDispatch: true }] })).toBe(true)
    expect(process.exitCode).toBe(1)
    expect(lines.join("\n")).toContain("Live review failed")
    expect(lines.join("\n")).toContain("why=uncertain-dispatch")
    expect(lines.join("\n")).toContain("where=site:arena")
    expect(lines.join("\n")).toContain("next=")
  } finally {
    console.error = original
    process.exitCode = before ?? 0
  }
})

test("H21-2 docs gate runs the three documentation-truth tests", () => {
  const ci = readText("../../.github/workflows/ci.yml")
  const job = ci.slice(ci.indexOf("\n  docs-gate:"),
    ci.indexOf("\n  test:"))
  for (const file of ["test/acceptance-matrix.test.mjs",
    "test/private-ids-policy.test.mjs",
    "test/magpie-gateway-toolcall.test.mjs"]) {
    expect(job).toContain(file)
    expect(existsSync(new URL(`../../${file}`, import.meta.url)))
      .toBe(true)
  }
  // The pre-existing docs-gate list is preserved, not replaced.
  for (const file of ["test/version.test.mjs",
    "test/project-language.test.mjs", "test/skip-budget.test.mjs",
    "test/browser/bug-hunt-cycle13a.test.mjs"])
    expect(job).toContain(file)
})

test("H21-3 browser job requires Chromium and forbids fixture skips", () => {
  const ci = readText("../../.github/workflows/ci.yml")
  const browser = ci.slice(ci.indexOf("\n  browser:"),
    ci.indexOf("\n  package:"))
  // Preflight runs after install and before the first shard.
  const install = browser.indexOf("playwright-core install")
  const preflight = browser.indexOf("node scripts/require-chromium.mjs")
  const shard = browser.indexOf("heartbeat every 60s")
  expect(install).toBeGreaterThan(-1)
  expect(preflight).toBeGreaterThan(install)
  expect(shard).toBeGreaterThan(preflight)
  expect(browser).toContain("MAXROUTER_REQUIRE_CHROMIUM: '1'")
  // The bun fixture step fails when its summary reports skips.
  const fixture = browser.slice(
    browser.indexOf("bun Chromium-fixture tests"))
  expect(fixture).toContain("accounts-activation.test.mjs")
  expect(fixture).toContain("MAXROUTER_REQUIRE_CHROMIUM: '1'")
  expect(fixture).toContain("Chromium fixture tests skipped")
  expect(fixture).toContain("exit 1")
  // Unit legs stay browser-optional: no require flag there, so
  // local and unit runs without Chromium keep skipping legitimately.
  const unit = ci.slice(ci.indexOf("\n  test:"),
    ci.indexOf("\n  dependency-audit:"))
  expect(unit).not.toContain("MAXROUTER_REQUIRE_CHROMIUM")
})

test("H21-3 preflight is a no-op unless Chromium is required", async () => {
  const idle = await checkChromiumFixture({ env: {},
    loadChromium: async () => { throw new Error("must not load") } })
  expect(idle).toMatchObject({ required: false, ok: true })

  const missing = await checkChromiumFixture({
    env: { MAXROUTER_REQUIRE_CHROMIUM: "1" },
    loadChromium: async () => ({
      executablePath: () => "/nonexistent/chrome",
      launch: async () => { throw new Error("must not launch") },
    }),
    exists: () => false,
  })
  expect(missing.ok).toBe(false)
  expect(missing.detail).toContain("why=playwright Chromium executable is missing")
  expect(missing.detail).toContain("where=scripts/require-chromium.mjs")
  expect(missing.detail).toContain("next=")

  let closed = false
  const present = await checkChromiumFixture({
    env: { MAXROUTER_REQUIRE_CHROMIUM: "1" },
    loadChromium: async () => ({
      executablePath: () => "/fake/chrome",
      launch: async () => ({ close: async () => { closed = true } }),
    }),
    exists: () => true,
  })
  expect(present.ok).toBe(true)
  expect(closed).toBe(true)

  const unlaunchable = await checkChromiumFixture({
    env: { MAXROUTER_REQUIRE_CHROMIUM: "1" },
    loadChromium: async () => ({
      executablePath: () => "/fake/chrome",
      launch: async () => { throw new Error("missing shared library") },
    }),
    exists: () => true,
  })
  expect(unlaunchable.ok).toBe(false)
  expect(unlaunchable.detail).toContain("why=playwright Chromium did not launch")
  expect(unlaunchable.detail).toContain("next=")
})

test("H21-3 preflight CLI exit codes: optional locally, required in CI", () => {
  const script = fileURLToPath(
    new URL("../../scripts/require-chromium.mjs", import.meta.url))
  const env = { ...process.env }
  delete env.MAXROUTER_REQUIRE_CHROMIUM
  const optional = spawnSync(process.execPath, [script],
    { env, encoding: "utf8", timeout: 30_000 })
  expect(optional.status).toBe(0)
  expect(optional.stdout).toContain("not required")

  // Force the exact missing-browser shape the fixture tests probe,
  // deterministically, even on a machine with Chromium installed.
  const emptyBrowsers = mkdtempSync(join(tmpdir(), "maxrouter-no-browsers-"))
  const required = spawnSync(process.execPath, [script], {
    env: { ...env, MAXROUTER_REQUIRE_CHROMIUM: "1",
      PLAYWRIGHT_BROWSERS_PATH: emptyBrowsers },
    encoding: "utf8", timeout: 30_000,
  })
  expect(required.status).toBe(1)
  expect(required.stderr).toContain("Chromium fixture preflight failed")
  expect(required.stderr).toContain("why=")
  expect(required.stderr).toContain("where=scripts/require-chromium.mjs")
  expect(required.stderr).toContain("next=")
  // Two real CLI processes, each allowed 30s by its spawn
  // timeout: measured timeout at 5161ms under lane load,
  // past the 5s test default. Assertions unchanged.
}, 90000)
