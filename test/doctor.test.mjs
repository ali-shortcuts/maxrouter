import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDoctor, formatReport, probeBrowserPresence, browserPresenceCheck } from "../src/doctor.mjs"
import { readBrowserConfig, optionsForSite } from "../src/browser/config.mjs"

test("offline doctor reports unmapped sites honestly and never claims live success", async () => {
  const old = process.env.MAXROUTER_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MAXROUTER_CONFIG_DIR = dir
  try {
    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(report.sites).toHaveLength(8)
    expect(report.sites.every((site) => site.liveChatVerified === false)).toBe(true)
    expect(report.sites.every((site) => JSON.stringify(site.authModes) === JSON.stringify(["existing-browser"]))).toBe(true)
    expect(report.sites.every((site) => site.existingBrowser === true)).toBe(true)
    expect(report.sites.find((site) => site.id === "duckai").manualGoogleStatus).toBe("not-offered")
    expect(report.sites.find((site) => site.id === "infinall").manualGoogleStatus).toBe("not-observed")
    expect(report.sites.find((site) => site.id === "g4f").mappingReady).toBe(false)
    expect(report.sites.find((site) => site.id === "gemma").mappingReady).toBe(true)
    expect(report.sites.filter((site) => site.mappingReady)).toHaveLength(4)
    // DeepSeek mappingReady is the structural driver only: login-gated,
    // zero modes signed-out, plugin live proof pending owner sign-in.
    expect(report.sites.find((site) => site.id === "deepseek").mappingReady).toBe(true)
    expect(report.checks.some((check) => check.id === "deepseek-login-gated"
      && check.warning)).toBe(true)
    expect(report.sites.find((site) => site.id === "duckai").mappingReady).toBe(true)
    expect(formatReport(report)).toContain("setup required")
    expect(JSON.stringify(report)).not.toContain("access_token")
  } finally {
    if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR; else process.env.MAXROUTER_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})
test("configuration rejects old APIs and unknown providers instead of silently enabling them", async () => {
  const old = process.env.MAXROUTER_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MAXROUTER_CONFIG_DIR = dir
  try {
    expect(readBrowserConfig()).toEqual({ sites: {} })
    await writeFile(join(dir, "browser.json"), JSON.stringify({ sites: { openrouter: {} } }))
    expect(() => readBrowserConfig()).toThrow("UNKNOWN_SITE")
    await writeFile(join(dir, "browser.json"), JSON.stringify({ apiBase: "secret", sites: {} }))
    expect(() => readBrowserConfig()).toThrow("BROWSER_CONFIG_INVALID")
    await writeFile(join(dir, "browser.json"), "not-json")
    expect(() => readBrowserConfig()).toThrow("BROWSER_CONFIG_INVALID_JSON")
    const broken = await runDoctor()
    expect(broken.ok).toBe(false)
    // Config failure keeps the full report shape for --json consumers.
    expect(broken.transport).toBe("browser-ui-only")
    expect(typeof broken.version).toBe("string")
    expect(broken.sites).toEqual([])
    await writeFile(join(dir, "browser.json"), JSON.stringify({ sites: { duckai: { channel: "msedge", selectors: { composer: "textarea" } } } }))
    expect(optionsForSite("duckai", { timeoutMs: 1000 }).channel).toBe("msedge")
    expect(optionsForSite("duckai", { selectors: { send: "#send" } }).selectors).toEqual({ composer: "textarea", send: "#send" })
  } finally {
    if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR; else process.env.MAXROUTER_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})

test("malformed saved selectors and malformed override records never silently use site defaults", async () => {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-strict-config-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  try {
    for (const selectors of [null, [], "", "textarea", 0, false]) {
      await writeFile(join(root, "browser.json"), JSON.stringify({ sites: { gemma: { selectors } } }))
      expect(() => optionsForSite("gemma")).toThrow()
    }
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites: {} }))
    for (const overrides of [null, [], "", false]) expect(() => optionsForSite("gemma", overrides)).toThrow()
    for (const selectors of [null, [], "", false]) expect(() => optionsForSite("gemma", { selectors })).toThrow()
    expect(optionsForSite("gemma", { selectors: undefined }).selectors).toEqual({})
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("doctor marks null site options invalid without echoing malformed option values", async () => {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-doctor-invalid-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites: { gemma: null } }))
    const first = await runDoctor()
    expect(first.sites.find((site) => site.id === "gemma").optionsValid).toBe(false)
    expect(first.sites.find((site) => site.id === "gemma").mappingReady).toBe(false)
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites: { gemma: { maxConversations: "private-invalid-value" } } }))
    const second = await runDoctor()
    expect(JSON.stringify(second)).not.toContain("private-invalid-value")
    expect(second.checks.find((check) => check.id === "gemma").detail).toContain("Invalid site options")
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("invalid channel values fail closed instead of selecting the default browser", async () => {
  const { validateOptions } = await import("../src/browser/runtime.mjs")
  for (const channel of [null, "", false, 0]) expect(() => validateOptions({ channel })).toThrow("INVALID_BROWSER_CHANNEL")
  for (const selectors of [null, [], "", false]) expect(() => validateOptions({ selectors })).toThrow("INVALID_SELECTORS")
  expect(() => validateOptions({ channel: undefined, selectors: undefined })).not.toThrow()
})

test("one unknown site id does not break other providers; doctor names the code", async () => {
  const old = process.env.MAXROUTER_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MAXROUTER_CONFIG_DIR = dir
  try {
    await writeFile(join(dir, "browser.json"), JSON.stringify({ sites: { removedsite: {}, duckai: { channel: "chrome" } } }))
    expect(optionsForSite("duckai").channel).toBe("chrome")
    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(report.checks[0].detail).toContain("UNKNOWN_SITE")
  } finally {
    if (old === undefined) delete process.env.MAXROUTER_CONFIG_DIR; else process.env.MAXROUTER_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})

// WAVE2-11: doctor wiring must read mappingReport facts, never mask a
// broken custom map with site defaults, keep one mapping shape, let
// picker readiness block ok, and name every failure in check detail.
async function doctorWithSites(sites, options) {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const previousBrowser = process.env.MAXROUTER_BROWSER_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-doctor-wiring-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  // Isolate the bug-monitor/profile root too: doctor reads it, and
  // the developer machine's real monitor state must not leak into
  // exact failure-list assertions.
  process.env.MAXROUTER_BROWSER_DIR = join(root, "browser")
  try {
    await writeFile(join(root, "browser.json"), JSON.stringify({ sites }))
    // Offline: the default-path bridge probe is injected reachable
    // unless a test overrides it; unit tests never ping the real
    // native-messaging bridge.
    return await runDoctor({
      existingBrowserProbe: async () => ({ ok: true }), ...options })
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    if (previousBrowser === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previousBrowser
    await rm(root, { recursive: true, force: true })
  }
}
const siteOf = (report, id) => report.sites.find((site) => site.id === id)
const checkOf = (report, id) => report.checks.find((check) => check.id === id)

test("doctor authModes/guestEligible come from mappingReport, not site.anonymous", async () => {
  const report = await doctorWithSites({})
  for (const site of report.sites) {
    expect(site.authModes).toEqual(site.mapping.authModes)
    expect(site.guestEligible).toBe(site.mapping.guestEligible)
    expect(site.mappingReady).toBe(site.mapping.chatReady)
  }
  // AskAI's landing page is anonymous but no guest chat was observed.
  expect(siteOf(report, "askai").guestEligible).toBe(false)
  expect(siteOf(report, "infinall").guestEligible).toBe(false)
  expect(siteOf(report, "arena").guestEligible).toBe(false)
  expect(siteOf(report, "duckai").guestEligible).toBe(true)
  expect(siteOf(report, "gemma").guestEligible).toBe(true)
  expect(siteOf(report, "g4f").guestEligible).toBe(true)
  expect(siteOf(report, "t3-chat").guestEligible).toBe(true)
})

test("broken custom selectors are named, never masked by site defaults", async () => {
  // Custom selector maps are isolated-profile configuration, so
  // each case opts out of the existing-browser default explicitly.
  const cases = [
    ["gemma", { existingBrowser: false, selectors: { turnMode: "bogus" } }, "INVALID_TURN_MODE"],
    ["gemma", { existingBrowser: false, selectors: { notASelector: "#x" } }, "INVALID_SELECTORS"],
    ["askai", { existingBrowser: false, selectors: { modelTrigger: "#picker" } }, "INVALID_MODEL_PICKER"],
    ["gemma", { existingBrowser: false, selectors: { modelIdAttribute: "href" } }, "INVALID_MODEL_ATTRIBUTE"]
  ]
  for (const [id, options, code] of cases) {
    const report = await doctorWithSites({ [id]: options })
    const site = siteOf(report, id)
    expect(site.optionsValid).toBe(true)
    expect(site.mappingReady).toBe(false)
    // Gemma/Duck defaults are chat-ready; a broken override must not
    // inherit that readiness in the nested mapping report.
    expect(site.mapping.chatReady).toBe(false)
    expect(site.mapping.pickerReady).toBe(false)
    expect(site.mapping.error).toBe(code)
    expect(site.mapping.missing).toEqual([code])
    expect(site.guestEligible).toBe(site.mapping.guestEligible)
    expect(site.authModes).toEqual(site.mapping.authModes)
    expect(checkOf(report, id).ok).toBe(false)
    expect(checkOf(report, id).detail).toContain(code)
    expect(checkOf(report, id).detail).not.toContain("Mapping present")
  }
})

test("invalid site options keep the full mapping shape instead of null", async () => {
  for (const options of [null, { maxConversations: "private-invalid-value" }]) {
    // Compare against an isolated-profile site's mapping shape;
    // the existing-browser default mapping carries its own
    // existingBrowser marker on top of the shared shape.
    const report = await doctorWithSites({
      gemma: options, duckai: { existingBrowser: false } })
    const gemma = siteOf(report, "gemma")
    const duck = siteOf(report, "duckai")
    expect(gemma.optionsValid).toBe(false)
    expect(gemma.mapping).not.toBeNull()
    expect(Object.keys(gemma.mapping).sort()).toEqual(Object.keys(duck.mapping).sort())
    expect(gemma.mapping.chatReady).toBe(false)
    expect(gemma.mapping.pickerReady).toBe(false)
    expect(gemma.mapping.error).toBe("INVALID_BROWSER_OPTIONS")
    expect(gemma.mapping.missing).toEqual(["INVALID_BROWSER_OPTIONS"])
    expect(gemma.mappingReady).toBe(false)
    expect(gemma.guestEligible).toBe(gemma.mapping.guestEligible)
    expect(gemma.authModes).toEqual(gemma.mapping.authModes)
    expect(checkOf(report, "gemma").ok).toBe(false)
    expect(checkOf(report, "gemma").detail).toContain("INVALID_BROWSER_OPTIONS")
    expect(checkOf(report, "gemma").detail).toContain("Invalid site options")
    expect(JSON.stringify(report)).not.toContain("private-invalid-value")
  }
})

test("pickerReady blocks ok: chat-ready without a picker is not configuration-ready", async () => {
  const chat = { composer: "#composer", send: "#send", newChat: "#new", assistant: ".answer", busy: ".busy" }
  const complete = { ...chat, modelSelect: "#model" }
  // Picker readiness is isolated-profile selector-map behaviour:
  // every site opts out of the existing-browser default so picker
  // readiness alone decides ok.
  const sites = {
    duckai: { existingBrowser: false },
    gemma: { existingBrowser: false },
    deepseek: { existingBrowser: false },
    g4f: { existingBrowser: false, selectors: { assistant: ".answer" } },
    askai: { existingBrowser: false, selectors: chat },
    "t3-chat": { existingBrowser: false, selectors: { assistant: ".answer", modelSelect: "#model" } },
    infinall: { existingBrowser: false, selectors: complete },
    arena: { existingBrowser: false, selectors: complete }
    // deepseek keeps its structural toggle driver: a custom CSS map
    // must not claim readiness for it, so it stays at defaults here.
  }
  const report = await doctorWithSites(sites, { browserProbe: async () => ({ chrome: true, msedge: false }) })
  const askai = siteOf(report, "askai")
  // Picker-less maps are never chatReady (7a28241c): mappingReady
  // follows chatReady, and the missing picker is named in missing.
  expect(askai.mappingReady).toBe(false)
  expect(askai.mapping.chatReady).toBe(false)
  expect(askai.mapping.pickerReady).toBe(false)
  expect(askai.mapping.missing).toContain("model picker")
  expect(askai.mapping.error).toBe("BROWSER_MAPPING_REQUIRED")
  expect(checkOf(report, "askai").ok).toBe(false)
  expect(checkOf(report, "askai").detail).toContain("BROWSER_CATALOGUE_UNAVAILABLE")
  expect(checkOf(report, "askai").detail).toContain("picker")
  // Every other site is ready, so picker readiness alone blocks ok.
  expect(report.checks.filter((check) => !check.ok).map((check) => check.id)).toEqual(["askai"])
  expect(report.ok).toBe(false)
  const fixed = await doctorWithSites({
    ...sites, askai: { existingBrowser: false, selectors: complete } },
    { browserProbe: async () => ({ chrome: true, msedge: false }) })
  expect(siteOf(fixed, "askai").mapping.pickerReady).toBe(true)
  expect(checkOf(fixed, "askai").ok).toBe(true)
  expect(fixed.ok).toBe(true)
})

test("check detail names every failure instead of hiding mapping behind executable/picker", async () => {
  const missingExe = "/nonexistent/maxrouter-doctor-browser"
  const unmapped = await doctorWithSites({
    askai: { existingBrowser: false, executablePath: missingExe } })
  const askaiDetail = checkOf(unmapped, "askai").detail
  expect(checkOf(unmapped, "askai").ok).toBe(false)
  expect(askaiDetail).toContain("BROWSER_MAPPING_REQUIRED")
  expect(askaiDetail).toContain("composer")
  expect(askaiDetail).toContain("BROWSER_CATALOGUE_UNAVAILABLE")
  expect(askaiDetail).toContain("executable")
  expect(siteOf(unmapped, "askai").mapping.error).toBe("BROWSER_MAPPING_REQUIRED")

  const broken = await doctorWithSites({
    gemma: { existingBrowser: false,
      selectors: { turnMode: "bogus" }, executablePath: missingExe }
  })
  const gemmaDetail = checkOf(broken, "gemma").detail
  expect(gemmaDetail).toContain("INVALID_TURN_MODE")
  expect(gemmaDetail).toContain("executable")
})

test("doctor executableFound: X_OK is POSIX-only, win32 has no execute bit", async () => {
  // A regular non-executable file: POSIX doctor reports it not
  // found-as-executable, simulated win32 doctor reports the
  // file found (Windows decides by .exe shape + ACL trust, and
  // access(X_OK) there proves nothing -- CI round 5 windows
  // unit). Same gate executableFile/requireSetupFile already use.
  const root = await mkdtemp(join(tmpdir(), "maxrouter-doctor-xok-"))
  try {
    const exe = join(root, "browser.exe")
    await writeFile(exe, "MZ\n", { mode: 0o644 })
    const sites = { gemma: { existingBrowser: false, executablePath: exe } }
    const win = await doctorWithSites(sites, { platform: "win32" })
    expect(siteOf(win, "gemma").executableFound).toBe(true)
    const posix = await doctorWithSites(sites, { platform: "linux" })
    expect(siteOf(posix, "gemma").executableFound).toBe(false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

// WAVE8B-5: per-model readiness UX. Doctor is offline (no model
// identity, no claims read), harness status is exact-identity; both
// share modelReadiness so tier/tool_call/next-action never drift.
import { modelReadiness, formatReadiness } from "../src/doctor.mjs"
import { BrowserHarness } from "../src/browser/harness.mjs"
import { newProfileId } from "../src/browser/profiles.mjs"

const flagsAt = (level, now = Date.now()) => ({
  level, listed: level >= 0, selectable: level >= 1, answers: level >= 2,
  continues: level >= 3, toolMarker: level >= 4, codingLoop: level >= 5,
  toolCallClaim: level >= 4, codingAgentClaim: level >= 5,
  repairAssisted: false, expiresAt: level < 0 ? null : now + 3_600_000
})
const readyMap = { chatReady: true, pickerReady: true, missing: [], error: null }

test("readiness: untested exact identity advertises no tool_call and names the dispatch-free test", () => {
  const r = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: flagsAt(-1), mapping: readyMap })
  expect(r.tier).toMatchObject({ level: -1, id: "untested", display: "untested" })
  expect(r.toolCall.advertised).toBe(false)
  expect(r.toolCall.reason).toBe("untested")
  expect(r.map.state).toBe("ready")
  expect(r.nextAction.id).toBe("run-model-test-l1")
  expect(r.nextAction.command).toContain("maxrouter_model_test")
  expect(r.nextAction.command).toContain('"upTo":1')
  expect(r.nextAction.command).toContain('"model":"ui-real"')
  expect(formatReadiness(r)).toContain("tool_call: not advertised (untested)")
  expect(formatReadiness(r)).toContain("next:")
})

test("readiness: L0-L3 is below-l4, next action is the explicit opt-in dispatch test to L4", () => {
  for (const level of [0, 1, 2, 3]) {
    const r = modelReadiness({ site: "duckai", model: "ui-x", auth: "signed-in",
      tested: flagsAt(level), mapping: readyMap })
    expect(r.tier.level).toBe(level)
    expect(r.tier.display).toStartWith(`L${level} `)
    expect(r.toolCall).toMatchObject({ advertised: false, reason: "below-l4" })
    expect(r.nextAction.id).toBe("run-model-test-l4")
    expect(r.nextAction.command).toContain('"upTo":4')
    expect(r.nextAction.summary).toContain("opt-in")
    expect(r.nextAction.summary).toContain("sends")
  }
})

test("readiness: L4/L5 proven advertises tool_call; forged or expired flags read untested", () => {
  const l4 = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: flagsAt(4), mapping: readyMap })
  expect(l4.tier.display).toBe("L4 Tool marker")
  expect(l4.toolCall).toMatchObject({ advertised: true, reason: "l4-proven" })
  expect(l4.nextAction.id).toBe("optional-l5-host-probe")
  const l5 = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: flagsAt(5), mapping: readyMap })
  expect(l5.toolCall).toMatchObject({ advertised: true, reason: "l4-proven" })
  expect(l5.nextAction.id).toBe("retest-before-expiry")
  const forged = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: { ...flagsAt(-1), level: 4, toolCallClaim: true }, mapping: readyMap })
  expect(forged.tier.level).toBe(-1)
  expect(forged.toolCall.advertised).toBe(false)
  const expired = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: { ...flagsAt(4), expiresAt: Date.now() - 1000 }, mapping: readyMap })
  expect(expired.tier.level).toBe(-1)
  expect(expired.toolCall.advertised).toBe(false)
})

test("readiness: opt-in enabled advertises without claiming a tier, map missing overrides everything", () => {
  const optIn = modelReadiness({ site: "gemma", model: "ui-real", auth: "guest",
    tested: flagsAt(1), mapping: readyMap, toolOptIn: true })
  expect(optIn.toolCall).toMatchObject({ advertised: true, reason: "opt-in-enabled" })
  expect(optIn.toolCall.detail).toContain("not a tested claim")
  expect(optIn.tier.level).toBe(1)
  expect(optIn.nextAction.id).toBe("run-model-test-l4")
  const noMap = modelReadiness({ site: "g4f", model: "ui-real", auth: "guest",
    tested: flagsAt(4), mapping: { chatReady: false, pickerReady: false,
      missing: ["assistant"], error: "BROWSER_MAPPING_REQUIRED" }, toolOptIn: true })
  expect(noMap.map.state).toBe("missing")
  expect(noMap.toolCall).toMatchObject({ advertised: false, reason: "map-missing" })
  expect(noMap.nextAction.id).toBe("complete-reviewed-map")
  expect(noMap.nextAction.command).toContain("maxrouter inspect g4f")
  expect(noMap.nextAction.steps.join(" ")).toContain("docs/BROWSER-MAPPING.md")
})

test("readiness: picker-missing and invalid maps get their own single next action", () => {
  const picker = modelReadiness({ site: "askai", model: "ui-x", auth: "guest",
    tested: flagsAt(-1), mapping: { chatReady: true, pickerReady: false, missing: [], error: null } })
  expect(picker.map.state).toBe("picker-missing")
  expect(picker.toolCall).toMatchObject({ advertised: false, reason: "picker-missing" })
  expect(picker.nextAction.id).toBe("configure-reviewed-picker")
  const invalid = modelReadiness({ site: "gemma", model: null, auth: null,
    mapping: { chatReady: false, pickerReady: false, missing: ["INVALID_TURN_MODE"], error: "INVALID_TURN_MODE" } })
  expect(invalid.map.state).toBe("invalid")
  expect(invalid.toolCall.reason).toBe("map-invalid")
  expect(invalid.nextAction.id).toBe("fix-browser-config")
  expect(invalid.nextAction.command).toContain("doctor")
})

test("doctor JSON and human output carry per-site readiness without inventing models or claims", async () => {
  const report = await doctorWithSites({})
  for (const site of report.sites) {
    expect(site.readiness.site).toBe(site.id)
    expect(site.readiness.model).toBeNull()
    expect(site.readiness.identityExact).toBe(false)
    expect(site.readiness.tier.level).toBe(-1)
    expect(site.readiness.toolCall.advertised).toBe(false)
    expect(typeof site.readiness.nextAction.summary).toBe("string")
    expect(site.readiness.nextAction.steps.length).toBeGreaterThan(0)
  }
  const gemma = siteOf(report, "gemma").readiness
  expect(gemma.map.state).toBe("ready")
  expect(gemma.toolCall.reason).toBe("identity-required")
  expect(gemma.nextAction.id).toBe("discover-exact-model")
  expect(gemma.nextAction.command).toContain("maxrouter_models")
  const g4f = siteOf(report, "g4f").readiness
  expect(g4f.map.state).toBe("missing")
  expect(g4f.toolCall.reason).toBe("map-missing")
  // g4f is unsupported by design on the existing-browser default:
  // the single next action names the enabling evidence, never an
  // isolated-mode switch as if that enabled chat.
  expect(g4f.nextAction.id).toBe("complete-reviewed-map")
  expect(g4f.nextAction.summary).toContain("g4f-unsupported-discovery")
  expect(g4f.nextAction.summary)
    .toContain("switching browser mode alone will not enable g4f")
  expect(g4f.nextAction.summary).not.toContain("existingBrowser to false")
  const human = formatReport(report)
  expect(human).toContain("readiness gemma (no exact model identity):")
  expect(human).toContain("tool_call: not advertised (identity-required)")
  expect(human).toContain("readiness g4f (no exact model identity):")
  expect(human).toContain("tool_call: not advertised (map-missing)")
  expect(human).toContain("next:")
  // Config-broken doctor keeps the shape: no sites, no readiness invented.
  const broken = await doctorWithSites({ gemma: null })
  expect(siteOf(broken, "gemma").readiness.map.state).toBe("invalid")
})

test("harness status/listSites readiness is exact-identity and map-honest", async () => {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "maxrouter-readiness-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  // Isolated-profile readiness/map honesty is the subject; opt
  // both fixture sites out of the existing-browser default.
  await writeFile(join(root, "browser.json"), JSON.stringify({ sites: {
    gemma: { existingBrowser: false }, g4f: { existingBrowser: false } } }))
  const emptyStore = { list: async () => [], load: async () => { throw new Error("BROWSER_CHECKPOINT_NOT_FOUND") } }
  const harness = new BrowserHarness({
    connections: { gemma: newProfileId(), g4f: newProfileId() },
    checkpointStore: emptyStore,
    runtimeFactory: () => ({ dispose: async () => {} })
  })
  try {
    const listed = harness.listSites()
    expect(listed.find((s) => s.id === "gemma").readiness.toolCall.reason).toBe("identity-required")
    expect(listed.find((s) => s.id === "g4f").readiness.toolCall.reason).toBe("map-missing")
    const exact = await harness.status({ site: "gemma", model: "ui-real", auth: "guest" })
    expect(exact.readiness).toMatchObject({ site: "gemma", model: "ui-real", auth: "guest", identityExact: true })
    expect(exact.readiness.tier.level).toBe(-1)
    expect(exact.readiness.toolCall).toMatchObject({ advertised: false, reason: "untested" })
    expect(exact.readiness.nextAction.command).toContain('"upTo":1')
    const aggregate = await harness.status({ site: "gemma" })
    expect(aggregate.readiness.identityExact).toBe(false)
    expect(aggregate.readiness.toolCall.reason).toBe("identity-required")
    const unmapped = await harness.status({ site: "g4f", model: "ui-x", auth: "guest", provider: "fixture" })
    expect(unmapped.readiness.map.state).toBe("missing")
    expect(unmapped.readiness.toolCall.reason).toBe("map-missing")
    expect(unmapped.readiness.nextAction.id).toBe("complete-reviewed-map")
  } finally {
    await harness.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("harness status readiness flips to L4-proven only after the exact identity earns it", async () => {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "maxrouter-readiness-l4-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  // L4 tool_call claims belong to the isolated profile; the
  // existing-browser default caps them, so opt out explicitly.
  await writeFile(join(root, "browser.json"), JSON.stringify({ sites: {
    gemma: { existingBrowser: false } } }))
  let answers = 0, remembered = null
  const nonceIn = (text) => text.match(/MR-[A-Z2-7]{8}/)?.[0]
  const turn = (answerText) => ({ answerText, dispatchCount: 1, cached: false,
    answerCountBefore: answers, answerCountAfter: ++answers,
    completionStable: true, challenge: false, errorCode: null,
    conversationId: "conv-double-1", onlyNewTurnSent: true })
  const probe = {
    async listModels(key) { return { models: [{ model: key.model, selectable: true, locked: false }],
      completenessProof: true, checkedModel: key.model, checkedUnchanged: true, dispatchCount: 0 } },
    async selectModel(key) { return { selectedModel: key.model, identityProof: "checked-state",
      reverifiedAfterFill: true, dispatchCount: 0, interstitial: null } },
    async sendTurn(request) {
      const nonce = nonceIn(request.prompt)
      if (request.tier === 4) return turn(["[[MAXROUTER_TOOL_CALL]]",
        JSON.stringify({ name: "maxrouter_model_test_echo", arguments: { code: nonce } }),
        "[[/MAXROUTER_TOOL_CALL]]"].join("\n"))
      if (request.tier === 3 && /again/.test(request.prompt)) return turn(remembered)
      if (request.tier === 3) remembered = nonce
      return turn([...nonce].reverse().join(""))
    },
    async sendToolResult(request) { return turn([...request.result.code].reverse().join("")) }
  }
  const harness = new BrowserHarness({ connections: { gemma: newProfileId() },
    checkpointStore: { list: async () => [], load: async () => { throw new Error("BROWSER_CHECKPOINT_NOT_FOUND") } },
    modelTestProbeFactory: async () => probe,
    runtimeFactory: () => ({ dispose: async () => {} }) })
  try {
    const before = await harness.status({ site: "gemma", model: "ui-real", auth: "guest" })
    expect(before.readiness.toolCall).toMatchObject({ advertised: false, reason: "untested" })
    await harness.modelTest({ site: "gemma", model: "ui-real", auth: "guest", upTo: 4 })
    const after = await harness.status({ site: "gemma", model: "ui-real", auth: "guest" })
    expect(after.readiness.tier.display).toBe("L4 Tool marker")
    expect(after.readiness.toolCall).toMatchObject({ advertised: true, reason: "l4-proven" })
    expect(formatReadiness(after.readiness)).toContain("tool_call: advertised (l4-proven)")
    // Wrong auth never inherits the claim.
    const wrong = await harness.status({ site: "gemma", model: "ui-real", auth: "signed-in" })
    expect(wrong.readiness.toolCall).toMatchObject({ advertised: false, reason: "untested" })
  } finally {
    await harness.dispose()
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("readiness: configured toolOptIns flip exact ui2- identity; absent opt-in names config example", () => {
  const now = Date.now()
  const model = `ui2-${"a".repeat(32)}`
  const optIns = [{ modelId: model, acknowledged: "enable tools (untested)",
    issuedAt: now - 1_000, expiresAt: now + 3_600_000 }]
  const enabled = modelReadiness({ site: "duckai", model, auth: "guest",
    tested: flagsAt(-1, now), mapping: readyMap, toolOptIns: optIns, now })
  expect(enabled.toolCall).toMatchObject({ advertised: true, reason: "opt-in-enabled" })
  expect(enabled.tier.level).toBe(-1)
  const absent = modelReadiness({ site: "duckai", model, auth: "guest",
    tested: flagsAt(-1, now), mapping: readyMap, toolOptIns: [], now })
  expect(absent.toolCall.advertised).toBe(false)
  expect(absent.nextAction.configExample.sites.duckai.toolOptIns[0])
    .toMatchObject({ modelId: model, acknowledged: "enable tools (untested)" })
  expect(absent.nextAction.steps.join("\n")).toContain("toolOptIns config example")
  expect(absent.nextAction.summary).toContain("owner-enable tools untested")
  // Expired opt-in does not flip; the example is offered again.
  const expired = modelReadiness({ site: "duckai", model, auth: "guest",
    tested: flagsAt(-1, now), mapping: readyMap, now,
    toolOptIns: [{ ...optIns[0], issuedAt: now - 7_200_000, expiresAt: now - 1 }] })
  expect(expired.toolCall.advertised).toBe(false)
  expect(expired.nextAction.configExample).toBeDefined()
})

test("readiness: a recorded marker failure outranks even a precomputed opt-in boolean", () => {
  const now = Date.now()
  const model = `ui2-${"b".repeat(32)}`
  const r = modelReadiness({ site: "duckai", model, auth: "guest",
    tested: { ...flagsAt(3, now), failed: true }, mapping: readyMap,
    toolOptIn: true, now })
  expect(r.toolCall.advertised).toBe(false)
  expect(r.toolCall.reason).not.toBe("opt-in-enabled")
})

// Connect-fix lane: an unconfigured isolated-profile site defaults
// to Chrome, so doctor must probe Chrome/Edge presence and warn
// naming the browser instead of reporting ready on an Edge-only
// (or browser-less) machine. Browser-presence warnings apply only
// to isolated sites; existing-browser-default sites use the
// already-open browser and get the bridge check instead.
const isolatedUnconfigured = Object.fromEntries(
  ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
    .map((id) => [id, { existingBrowser: false }]))
test("doctor names Edge fallback when isolated sites are unconfigured and only Microsoft Edge is found", async () => {
  const report = await doctorWithSites(isolatedUnconfigured, {
    browserProbe: async () => ({ chrome: false, msedge: true })
  })
  const browser = checkOf(report, "browser")
  expect(browser).toBeDefined()
  expect(browser.ok).toBe(true)
  expect(browser.warning).toBeFalsy()
  expect(browser.detail).toContain("Google Chrome was not found")
  expect(browser.detail).toContain("falls back to Microsoft Edge")
  expect(browser.detail).toContain('"channel": "msedge"')
})

test("doctor fails naming both browsers when isolated sites are unconfigured and neither is found", async () => {
  const report = await doctorWithSites(isolatedUnconfigured, {
    browserProbe: async () => ({ chrome: false, msedge: false })
  })
  const browser = checkOf(report, "browser")
  expect(browser).toBeDefined()
  expect(browser.ok).toBe(false)
  expect(browser.detail).toContain("neither Google Chrome nor Microsoft Edge was found")
  expect(browser.detail).toContain("install Google Chrome or Microsoft Edge")
  expect(browser.detail).toContain("BROWSER_LAUNCH_FAILED")
})

test("doctor names Google Chrome when isolated sites are unconfigured and Chrome is found", async () => {
  const report = await doctorWithSites(isolatedUnconfigured, {
    browserProbe: async () => ({ chrome: true, msedge: false })
  })
  const browser = checkOf(report, "browser")
  expect(browser).toBeDefined()
  expect(browser.ok).toBe(true)
  expect(browser.warning).toBeFalsy()
  expect(browser.detail).toContain("Google Chrome was found")
  expect(browser.detail).toContain("used by default")
})

test("doctor probes an explicit msedge channel instead of assuming Edge exists", async () => {
  let probes = 0
  const sites = Object.fromEntries(
    ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
      .map((id) => [id, { existingBrowser: false, channel: "msedge" }]))
  const report = await doctorWithSites(sites, {
    browserProbe: async () => { probes++; return { chrome: false, msedge: false } }
  })
  // An explicit channel is never substituted, so its presence is
  // probed once and a missing Edge fails by name.
  expect(probes).toBe(1)
  expect(checkOf(report, "browser")).toBeUndefined()
  const edge = checkOf(report, "browser-msedge")
  expect(edge).toBeDefined()
  expect(edge.ok).toBe(false)
  expect(edge.detail).toContain('"channel": "msedge"')
})

test("doctor browser warning names only the unconfigured isolated sites", async () => {
  const report = await doctorWithSites({
    ...isolatedUnconfigured,
    gemma: { existingBrowser: false, channel: "msedge" } }, {
    browserProbe: async () => ({ chrome: false, msedge: true })
  })
  const browser = checkOf(report, "browser")
  expect(browser.detail).toContain("duckai")
  expect(browser.detail).not.toContain("gemma")
})

test("browser presence probe checks Windows install locations and Linux PATH without leaking paths", async () => {
  const win = await probeBrowserPresence({
    platform: "win32",
    env: {
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      LOCALAPPDATA: "C:\\Users\\fixture\\AppData\\Local",
      PATH: ""
    },
    fileExists: async (path) =>
      path.endsWith("Microsoft\\Edge\\Application\\msedge.exe")
  })
  expect(win).toEqual({ chrome: false, msedge: true })
  const linux = await probeBrowserPresence({
    platform: "linux",
    env: { PATH: "/opt/fixture-bin:/usr/bin" },
    fileExists: async (path) => path === "/usr/bin/google-chrome"
  })
  expect(linux).toEqual({ chrome: true, msedge: false })
  const check = browserPresenceCheck({
    chrome: false, msedge: true, unconfiguredSiteIds: ["duckai"] })
  expect(check.detail).not.toContain("C:\\")
  expect(browserPresenceCheck({
    chrome: false, msedge: false, unconfiguredSiteIds: [] })).toBeNull()
})

test("clean machine: one ordered setup path, unwired sites warn instead of failing forever", async () => {
  // A clean machine means isolated config/profile roots: the real
  // bug-monitor state of the machine running the test is not part
  // of this fixture.
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const previousBrowser = process.env.MAXROUTER_BROWSER_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-doctor-clean-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  process.env.MAXROUTER_BROWSER_DIR = join(root, "browser")
  let report
  try {
    report = await runDoctor({
      existingBrowserProbe: async () => {
        throw new Error("EXISTING_BROWSER_NOT_SET_UP")
      }
    })
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    if (previousBrowser === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previousBrowser
    await rm(root, { recursive: true, force: true })
  }
  const text = formatReport(report)
  // Numbered path directly under the headline, exact commands.
  const lines = text.split("\n")
  expect(lines[1]).toBe("Setup path (in order):")
  expect(text).toContain("1) Open your one Chrome/Edge and load the extension")
  expect(text).toContain("2) Run the one-time setup: maxrouter existing-browser setup --browser chrome")
  expect(text).toContain("5) Verify: maxrouter existing-browser ping")
  expect(text).toContain("6) In Magpie/OpenCode, Connect a site")
  // By-design fail-closed sites are warnings: a correct setup can
  // reach green; only the missing bridge fails here.
  for (const id of ["g4f", "askai", "t3-chat", "infinall"]) {
    const check = report.checks.find((entry) => entry.id === id)
    expect(check.ok).toBe(true)
    expect(check.warning).toBe(true)
    expect(check.detail).toContain("EXISTING_BROWSER_SITE_UNSUPPORTED")
    // The fail-closed descriptor message already ends with its
    // inner-stage sentence; doctor must not append it a second time
    // ("Inner stage: X. Inner stage: X.") in either warning.
    expect(check.detail.match(/Inner stage:/g)).toHaveLength(1)
    expect(check.detail).toContain(`Inner stage: ${id}-unsupported-discovery.`)
    const connect = report.checks.find(
      (entry) => entry.id === `${id}-existing-browser`)
    expect(connect.detail.match(/Inner stage:/g)).toHaveLength(1)
    expect(connect.detail).toContain(`Inner stage: ${id}-unsupported-connect.`)
  }
  expect(text).not.toMatch(/Inner stage: ([a-z0-9-]+)\. Inner stage: \1\./)
  expect(report.checks.filter((check) => !check.ok).map((check) => check.id))
    .toEqual(["existing-browser-bridge"])
})

test("doctor unsupported-site warnings name the inner stage exactly once", async () => {
  // Tarball-smoke defect on f6716bfc: failClosedSiteDetail's message
  // already ends with "Inner stage: <stage>.", and doctor appended
  // the same clause again, printing it twice per warning.
  const report = await doctorWithSites({})
  for (const id of ["g4f", "askai", "t3-chat", "infinall"]) {
    for (const checkId of [id, `${id}-existing-browser`]) {
      const detail = checkOf(report, checkId).detail
      expect(detail.match(/Inner stage:/g)).toHaveLength(1)
      expect(detail).toContain("Next step:")
    }
    expect(checkOf(report, id).detail)
      .toContain(`Inner stage: ${id}-unsupported-discovery.`)
    expect(checkOf(report, `${id}-existing-browser`).detail)
      .toContain(`Inner stage: ${id}-unsupported-connect.`)
  }
  const human = formatReport(report)
  expect(human).not.toMatch(/Inner stage: ([a-z0-9-]+)\. Inner stage: \1\./)
  // Isolated-browser mapping refusal carries the same descriptor
  // message plus the missing-controls list, stage still once.
  const isolated = await doctorWithSites({ g4f: { existingBrowser: false } })
  const failure = checkOf(isolated, "g4f").detail
  expect(failure).toContain("BROWSER_MAPPING_REQUIRED")
  expect(failure.match(/Inner stage:/g)).toHaveLength(1)
  expect(failure).toContain("Inner stage: g4f-unsupported-discovery.")
  expect(failure).toContain("Missing controls:")
})
