// Sprint 86 doctor-cli lane regression: H70-6/H70-7/H70-8/H70-10,
// H74-7/H74-9/H74-10 plus beyond-cap doctor/preflight/CLI items.
import { test, expect } from "bun:test"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { appendDiagnosticsLog, sanitizedBugRecord }
  from "../../src/browser/diagnostics.mjs"
import { sanitizedMigrationDetail, accountReadiness, formatReport }
  from "../../src/doctor.mjs"
import { assessPreflight, pageObservation, preflightError }
  from "../../src/browser/preflight.mjs"
import { SITES } from "../../src/browser/sites.mjs"

const exec = promisify(execFile)
const entryWith = async (snapshot) => {
  const root = await mkdtemp(join(tmpdir(), "s86-diag-"))
  try {
    const path = await appendDiagnosticsLog("duckai", snapshot, { root })
    return JSON.parse((await readFile(path, "utf8")).trim())
  } finally { await rm(root, { recursive: true, force: true }) }
}
const button = (label, extra = {}) => ({
  stage: "send", code: "BROWSER_LAYOUT_CHANGED",
  buttons: [{ role: "button", label, type: "button", testid: null,
    disabled: false, w: 10, h: 10, pos: "right", ...extra }] })

test("H70-6/H74-9 phone/card/code digit runs never persist as labels", async () => {
  for (const label of ["4111_1111_1111_1111", "415_555_0132",
    "123456", "\uFF14\uFF11\uFF15\uFF15\uFF15\uFF15\uFF10\uFF11\uFF13\uFF12", "415 555 0132", "+1 (415) 555-0132"])
    expect((await entryWith(button(label))).buttons[0].label).toBeNull()
  expect((await entryWith(button("Send message"))).buttons[0].label)
    .toBe("Send message")
})

test("H70-8/H74-9 segmented/non-ASCII opaque ids and role tokens drop", async () => {
  for (const label of ["abcd-efgh-ijkl-mnop-qrst",
    "a1b2.c3d4.e5f6.g7h8", "\u043F\u0440\u0438\u0432\u0435\u04421234567890abc"])
    expect((await entryWith(button(label))).buttons[0].label).toBeNull()
  const entry = await entryWith(button("Send",
    { role: "4111_1111_1111_1111", type: "abcd-efgh-ijkl-mnop" }))
  expect(entry.buttons[0].role).toBeNull()
  expect(entry.buttons[0].type).toBeNull()
  expect(sanitizedBugRecord("duckai",
    { model: "4111_1111_1111_1111" }).model).toBeNull()
})

test("H70-7 migration why secret phrase/key never crosses doctor", () => {
  const detail = sanitizedMigrationDetail({
    code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
    migrationDetail: {
      code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
      innerStage: "config-migration-shape", file: "browser.json",
      why: "old browser.json: unknown site 'password is hunter2secret'",
      nextStep: "correct the shape of browser.json, then run doctor again" } })
  expect(JSON.stringify(detail)).not.toContain("hunter2secret")
  expect(JSON.stringify(detail)).not.toContain("password is")
  const known = sanitizedMigrationDetail({
    code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
    migrationDetail: {
      code: "BROWSER_PROFILE_MIGRATION_CONFLICT",
      innerStage: "config-migration-shape", file: "browser.json",
      why: "old browser.json: unknown site 'duckai'",
      nextStep: "correct the shape, then run doctor again" } })
  expect(known.why).toContain("'duckai'")
})

test("H70-10 DeepSeek quota/Terms banner never preflights ok", async () => {
  const base = { tabOpen: true, onSite: true, mappingReady: true,
    challenge: false, navigationFailure: null, loginState: "authenticated",
    busy: false, composer: { count: 1, editable: true, empty: true } }
  const quota = assessPreflight({ ...base, siteGate: "quota" },
    { siteId: "deepseek", auth: "required" })
  expect(quota.ok).toBe(false)
  expect(quota.code).toBe("BROWSER_RATE_LIMITED")
  expect(quota.innerStage).toBe("deepseek-quota-banner")
  expect(quota.guidance).toContain("nothing was dispatched")
  const terms = assessPreflight({ ...base, termsOverlay: true },
    { siteId: "deepseek", auth: "required" })
  expect(terms.ok).toBe(false)
  expect(terms.code).toBe("BROWSER_TERMS_REQUIRED")
  expect(terms.innerStage).toBe("gate-terms")
  const error = preflightError(terms)
  expect(error.message).toContain("BROWSER_TERMS_REQUIRED")
  expect(error.termsGate).toBe(true)
  expect(error.notDispatched).toBe(true)
  // pageObservation stamps the gate from the DeepSeek scan shape.
  const site = SITES.find((entry) => entry.id === "deepseek")
  const page = { isClosed: () => false, url: () => site.url,
    evaluate: async () => ({ composerCount: 1, composerEditable: true,
      composerValue: "", challenge: false, busy: false,
      loginWall: false, errorKind: "quota", termsOverlay: false,
      deepThink: { count: 0 }, search: { count: 0 }, answers: [] }) }
  const obs = await pageObservation(page, site,
    { composer: "x", send: "y", assistant: "z" })
  if (obs.mappingReady) {
    expect(obs.siteGate).toBe("quota")
    expect(obs.loginState).toBe("unknown")
  }
})

test("beyond-cap accountReadiness invalid id offers no default command", () => {
  const r = accountReadiness({ site: "gemma",
    account: { id: "bad id!", label: "Work", index: 2, active: false },
    mapping: { chatReady: true, pickerReady: true, missing: [] } })
  expect(r.toolCall.advertised).toBe(false)
  expect(r.toolCall.reason).toBe("account-id-invalid")
  expect(r.nextAction.command).toBeNull()
  expect(JSON.stringify(r)).not.toContain("bad id")
})

test("beyond-cap setup path only for not-connected bridge", () => {
  const report = { ok: false, checks: [], sites: [],
    bugMonitor: null,
    existingBrowserBridge: { reachable: false,
      code: "EXISTING_BROWSER_RESPONSE_INVALID", siteIds: ["duckai"] } }
  expect(formatReport(report)).not.toContain("Setup path (in order)")
  report.existingBrowserBridge.code = "EXISTING_BROWSER_NOT_CONNECTED"
  expect(formatReport(report)).toContain("Setup path (in order)")
})

test("H74-10/H74 beyond bugs CLI refuses --site on report/self-test", async () => {
  for (const args of [["bugs", "report", "--site", "duckai"],
    ["bugs", "self-test", "--site", "duckai"]]) {
    const result = await exec(process.execPath,
      ["bin/maxrouter.mjs", ...args],
      // fileURLToPath cwd: URL.pathname is "/D:/a/..." on
      // Windows, which spawn rejects as a working directory.
      { cwd: fileURLToPath(new URL("../..", import.meta.url)) })
      .then(() => null, (error) => error)
    expect(result).not.toBeNull()
    expect(String(result.stderr)).toContain("USAGE_ERROR")
  }
}, 60_000)
