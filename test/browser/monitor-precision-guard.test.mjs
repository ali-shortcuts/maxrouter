import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import {
  BUG_CAUSES, BUG_INNER_STAGES, BUG_NEXT_ACTIONS, BUG_SITE_VERDICTS,
  sanitizeBugEvent, siteVerdictOf
} from "../../src/browser/bug-monitor.mjs"
import { projectPopupExport } from "../../src/browser/extension-popup.mjs"
import { formatBugReport } from "../../src/browser/bug-report.mjs"

// Monitor precision guard (owner live reports 2026-12-25: top cause
// state-unproven=61; Arena identity drift repeat=22 and Duck.ai
// conversation conflict repeat=39 with innerStage=-; Gemma
// BROWSER_TAB_UNAVAILABLE with a generic next step). A classified
// failure must pinpoint exactly: precise cause, precise next
// action, and the inner stage naming which control/phase broke.
// Generic state-unproven / layout-changed / conflict verdicts
// without an inner stage are defects and fail this guard.
const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const read = (rel) => readFileSync(join(ROOT, rel), "utf8")

// Terminal-precise allowlist: the code itself is the exact
// diagnosis and no inner control exists to name. Every entry
// documents why; anything else generic fails.
const TERMINAL_PRECISE = new Map([
  // Pre-dispatch ambiguous answer shape: cause is honestly
  // state-unproven, but the answer-shape inner stage is required
  // evidence (asserted below), so the verdict still pinpoints.
  ["BROWSER_AMBIGUOUS_RESPONSE", "answer-shape stage required"],
  // Bridge state truly unknown; checking the tab is the exact step.
  ["EXISTING_BROWSER_STATE_UNKNOWN", "state unknown by definition"],
  // Tool marker/result protocol mismatches: guard detail rides in
  // the particle and sending the monitor file is the exact step.
  ["BROWSER_TOOL_MARKER_DRIFT", "guard detail + send file"],
  ["BROWSER_TOOL_PROSE_ACTION_CLAIM", "guard detail + send file"],
  ["BROWSER_TOOL_TEST_FAILED", "guard detail + send file"],
  // Dynamic prefix literal in the classifier, not a raised code.
  ["BROWSER_ARENA_SWITCH", "classifier prefix, never raised"]
])
const isTerminalPrecise = (code) => TERMINAL_PRECISE.has(code)
  || /^BROWSER_TOOL_RESULT_/.test(code)
const NOT_FAILURES = new Set([
  "COOKIE_IMPORT_OK", "COOKIE_VALIDATE_OK", "MODEL_CAPABILITIES_OK",
  // startsWith prefix in the shipped setup script, never raised as
  // a code itself; the real EXISTING_BROWSER_EXTENSION_ID_INVALID /
  // _MISMATCH codes are scanned from src and asserted present below.
  "EXISTING_BROWSER_EXTENSION_ID"
])

function sourceFiles(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory()
      ? sourceFiles(join(dir, entry.name))
      : /\.(mjs|js)$/.test(entry.name) ? [join(dir, entry.name)] : [])
}
// Shipped module paths derived from the package.json "files"
// allowlist, not hardcoded: the previous src/bin/extension list
// silently missed codes raised only in shipped scripts, examples
// and integrations. Directory entries expand recursively;
// individual entries are taken as-is, so a missing one fails loudly
// on read. dist/ is build output generated from the scanned
// src/*.ts sources and stays out, as before.
const MODULE_FILE = /\.(mjs|js|ts|mts)$/
function shippedModulePaths(files) {
  const paths = []
  const expand = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) expand(rel)
      else if (MODULE_FILE.test(entry.name)) paths.push(rel)
    }
  }
  for (const entry of files) {
    if (entry.startsWith("!") || entry === "dist") continue
    if (MODULE_FILE.test(entry)) { paths.push(entry); continue }
    const path = join(ROOT, entry)
    if (existsSync(path)) { if (!statSync(path).isDirectory()) continue }
    else if (/\.[^/]+$/.test(entry)) continue // non-module file entry
    expand(entry)
  }
  return [...new Set(paths)].sort()
}
const pkgFiles = JSON.parse(read("package.json")).files
function knownCodes() {
  const codes = new Set(["UNKNOWN_SITE"])
  // Union, never a replacement: the previous walks stay, and every
  // shipped module from the allowlist joins them.
  const files = [...new Set([...sourceFiles("src"), ...sourceFiles("bin"),
    ...sourceFiles("extension"),
    "index.mjs", "opencode.mjs", "opencode2.mjs",
    ...shippedModulePaths(pkgFiles)]
    .map((file) => file.split(sep).join("/")))]
  for (const file of files) {
    for (const match of read(file).matchAll(/"([A-Z][A-Z0-9_]{2,63})"/g)) {
      const code = match[1]
      if (!/^(BROWSER|EXISTING|ARENA|INVALID|MODEL|COOKIE|ONE|ACCOUNT|SELF_UPDATE)_/
        .test(code) || code.endsWith("_")) continue
      if (NOT_FAILURES.has(code)) continue
      codes.add(code)
    }
  }
  return [...codes].sort()
}
const failureEvent = (code, extra = {}) => sanitizeBugEvent({
  site: "arena", operation: "chat", stage: "chat-turn",
  outcome: "failed",
  error: Object.assign(new Error(code), extra),
  retry: { dispatched: false } })

describe("monitor precision guard", () => {
  test("every known code has a precise cause and next action", () => {
    const codes = knownCodes()
    expect(codes.length).toBeGreaterThan(400)
    const generic = []
    for (const code of codes) {
      const { cause, nextAction } = failureEvent(code).detail
      if (!BUG_CAUSES.includes(cause)
        || !BUG_NEXT_ACTIONS.includes(nextAction))
        generic.push(`${code}: unlisted cause=${cause} next=${nextAction}`)
      else if (!isTerminalPrecise(code)
        && (cause === "unknown"
          || (cause === "state-unproven"
            && nextAction === "check-site-tab-manually")
          || (cause === "tool-guard"
            && nextAction === "send-bug-monitor-file")))
        generic.push(`${code}: generic cause=${cause} next=${nextAction}`)
    }
    expect(generic).toEqual([])
    // Source-tree scan for known codes: measured up to 2.5s under
    // parallel-lane load, half the 5s default; assertions and
    // scan scope unchanged, budget is honest.
  }, 30000)

  test("known-code scan set is derived from the package.json files allowlist", () => {
    // Regression: a newly shipped scripts/*.mjs entry, or a new
    // examples/*.mjs under the shipped examples directory, must
    // contribute its codes without a hardcoded list extension.
    expect(shippedModulePaths(["scripts/example-shipped.mjs"]))
      .toEqual(["scripts/example-shipped.mjs"])
    expect(shippedModulePaths(["examples"])).toContain("examples/smoke.mjs")
    const shipped = shippedModulePaths(pkgFiles)
    for (const path of ["scripts/setup-existing-browser.mjs",
      "examples/harness.mjs", "integrations/deepseek-harness/bridge.ts",
      "index.d.mts"])
      expect(shipped).toContain(path)
    expect(shipped).not.toContain("scripts/build-version.mjs")
    // Codes raised only outside the old src/bin/extension list are
    // known now, and the setup-script prefix exclusion above does
    // not hide the real extension-id codes.
    const codes = knownCodes()
    for (const code of ["BROWSER_PROVIDER_UNSUPPORTED",
      "BROWSER_PROVIDER_CONFIG_INVALID", "BROWSER_SESSION_ID_REQUIRED",
      "INVALID_MODEL_IDENTITY", "EXISTING_BROWSER_EXTENSION_ID_INVALID",
      "EXISTING_BROWSER_EXTENSION_ID_MISMATCH"])
      expect(codes).toContain(code)
    expect(codes).not.toContain("EXISTING_BROWSER_EXTENSION_ID")
    // Second known-code scan: same budget class as the guard above.
  }, 30000)

  test("stage-required verdicts without innerStage are incomplete", () => {
    // The exact owner shapes: drift, conflict, layout, catalogue.
    const shapes = [
      ["BROWSER_ARENA_IDENTITY_DRIFT", "identity-drift",
        "reselect-model-manually", "arena-identity-stale"],
      ["BROWSER_CONVERSATION_CONFLICT", "conversation-conflict",
        "start-new-conversation", "conflict-active-conversation"],
      ["BROWSER_LAYOUT_CHANGED", "layout-changed",
        "update-site-mapping", "picker-open"],
      ["BROWSER_CATALOGUE_UNAVAILABLE", "catalogue-empty",
        "check-sign-in-and-refresh-models", "arena-discover"],
      ["BROWSER_CONVERSATION_BUSY", "conversation-busy",
        "wait-for-current-operation", "conversation-busy"],
      ["BROWSER_CHAT_NOT_EMPTY", "composer-draft-present",
        "clear-composer-draft-manually", "composer-draft"],
      ["BROWSER_TAB_UNAVAILABLE", "not-connected",
        "reopen-site-tab", "tab-open"]
    ]
    for (const [code, cause, nextAction, innerStage] of shapes) {
      const bare = failureEvent(code)
      expect(bare.detail.cause, code).toBe(cause)
      expect(bare.detail.nextAction, code).toBe(nextAction)
      if (code !== "BROWSER_TAB_UNAVAILABLE") {
        // Without the inner stage the evidence must say incomplete:
        // a verdict reader can never mistake it for pinpointed.
        expect(bare.detail.evidence.complete, code).toBe(false)
        expect(bare.detail.evidence.missing, code)
          .toContain("inner-stage")
      }
      const precise = failureEvent(code, { innerStage })
      expect(precise.detail.innerStage, code).toBe(innerStage)
      expect(precise.detail.evidence.complete, code).toBe(true)
      const verdict = siteVerdictOf([precise], "arena")
      expect(verdict.lastFailure.innerStage, code).toBe(innerStage)
      expect(verdict.nextStep, code).toBe(nextAction)
      expect(BUG_SITE_VERDICTS).toContain(verdict.state)
      const line = formatBugReport({ version: "0.8",
        totals: { events: 1, failures: 1, successes: 0 },
        verdicts: { arena: verdict } })
      expect(line, code).toContain(`innerStage=${innerStage}`)
      expect(line, code).not.toContain("innerStage=-")
    }
  })

  test("one identical inner-stage enum in every layer", () => {
    const layers = [
      ["src/browser/bug-monitor.mjs",
        /BUG_INNER_STAGES = Object\.freeze\(\[(.*?)\]\)/s],
      ["src/browser/extension-popup.mjs",
        /ERROR_STAGES = new Set\(\[(.*?)\]\)/s],
      ["src/browser/existing-browser.mjs",
        /EXISTING_BROWSER_ERROR_STAGES = new Set\(\[(.*?)\]\)/s],
      ["extension/content.js", /ERROR_STAGES = new Set\(\[(.*?)\]\);/s],
      ["extension/background.js", /ERROR_STAGES = new Set\(\[(.*?)\]\);/s],
      ["extension/popup.js", /ERROR_STAGES = new Set\(\[(.*?)\]\);/s]
    ]
    for (const [file, pattern] of layers) {
      const match = pattern.exec(read(file))
      expect(match, file).not.toBeNull()
      const stages = [...match[1].matchAll(/"([a-z0-9-]+)"/g)]
        .map((entry) => entry[1])
      expect(stages, file).toEqual([...BUG_INNER_STAGES])
    }
    // Every stage survives monitor sanitize + popup export.
    for (const innerStage of BUG_INNER_STAGES) {
      const event = failureEvent("BROWSER_LAYOUT_CHANGED",
        { innerStage })
      expect(event.detail.innerStage, innerStage).toBe(innerStage)
      const exported = projectPopupExport({
        summary: { totals: {}, latestFailures: [event] },
        events: [event], hostVersion: "0.8", clientVersion: "0.8",
        extensionVersion: "0.8" })
      expect(exported.events[0].errorStage, innerStage)
        .toBe(innerStage)
      expect(exported.events[0].cause).toBe(innerStage === "tab-incognito-window" ? "incognito-window" : "layout-changed")
      expect(exported.events[0].evidence.complete).toBe(true)
    }
  })

  test("content script never fails without an inner stage", () => {
    const text = read("extension/content.js")
    const stageless = []
    for (const match of text.matchAll(
      /fail\("([A-Z_]+)"(?:\s*,\s*(?:true|false))?\s*\)/g))
      stageless.push(match[1])
    expect(stageless).toEqual([])
    // Gate verdicts carry their gate stage into the guard throw.
    for (const stage of ["gate-challenge", "gate-terms", "gate-quota",
      "gate-login", "arena-identity-stale", "composer-draft",
      "conversation-busy", "op-in-flight", "turn-deadline",
      "send-click", "answer-shape", "unexpected-error"])
      expect(text, stage).toContain(`"${stage}"`)
  })

  test("background and host failures name stage or field", () => {
    const background = read("extension/background.js")
    for (const stage of ["queue-deadline", "tab-open", "tab-message",
      "op-deadline", "reply-shape", "content-script-orphaned",
      "request-shape", "gate-login"])
      expect(background, stage).toContain(`errorStage: "${stage}"`)
    expect(background).toContain('"mapping-missing"')
    // The exact field crosses the wire to the host validator.
    expect(background).not.toContain("_localField")
    expect(background).not.toContain("_openField")
    const host = read("src/browser/existing-browser.mjs")
    // Fresh sessions roll the tab onto a fresh thread instead of
    // conflicting with the active conversation or a changed model
    // (owner export 2026-12-25), so the host conflict emitters are
    // the precise history/thread stages below; the monitor lane's
    // conflict-active-conversation/conflict-model-changed stages
    // stay in the closed enum union for older reporters.
    for (const stage of ["conflict-history-mismatch",
      "conflict-thread-unproven",
      "catalogue-lookup", "catalogue-identity", "request-messages",
      "request-model", "profile-mismatch", "runtime-disposed",
      "queue-capacity", "quarantine-retry", "answer-empty"])
      expect(host, stage).toContain(`innerStage: "${stage}"`)
    expect(host).not.toContain(
      'throw new Error("BROWSER_CONVERSATION_CONFLICT')
    expect(host).not.toContain(
      'throw new Error("BROWSER_MODEL_UNAVAILABLE")')
  })

  test("isolated driver stages are all in the closed enum", () => {
    const ui = read("src/browser/ui.mjs")
    const stages = new Set()
    for (const match of ui.matchAll(
      /(?:stage: |withUiTimeoutStage\(|uiTimeoutError\(|layoutError\()"([a-z-]+)"/g))
      stages.add(match[1])
    for (const match of ui.matchAll(
      /innerStage: \{ value: "([a-z-]+)"/g))
      stages.add(match[1])
    // Outer operation stages, not inner control stages.
    stages.delete("send-and-wait")
    expect(stages.size).toBeGreaterThan(15)
    for (const stage of stages)
      expect(BUG_INNER_STAGES, stage).toContain(stage)
    const deepseek = read("src/browser/deepseek-driver.mjs")
    for (const match of deepseek.matchAll(
      /innerStage: "([a-z-]+)"/g))
      expect(BUG_INNER_STAGES, match[1]).toContain(match[1])
    expect(deepseek).not.toMatch(/layoutError\("[^"]*"\)/)
  })
})
