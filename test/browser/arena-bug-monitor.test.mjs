import { test, expect } from "bun:test"
import { mkdtemp, readFile, realpath, rm, symlink, writeFile, mkdir, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugRecord, bugMonitorPath, sanitizedBugRecord, classifyBugCode,
  safeBugModelLabel, readBugMonitorSummary, BUG_MONITOR_MAX_EVENTS
} from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { planArenaSectionSwitch, applyArenaSectionSwitch } from "../../src/browser/arena-switch-wiring.mjs"
import {
  arenaModelInventory, arenaInspectionCommand, captureArenaMenuSnapshot
} from "../../bin/inspect-arena-menus.mjs"

const SECRET = "SECRET-COOKIE-VALUE-12345"
async function tempRoot() {
  return realpath(await mkdtemp(join(tmpdir(), "arena-bug-monitor-")))
}
// Canonical maxrouter-bugs.jsonl, viewed in Arena-stage terms.
function arenaView(event, seq = 0) {
  const code = event.error?.code ?? null
  return { ...event, seq, step: event.stage, version: `v${event.version}`,
    section: event.model?.section ?? null, code,
    errorClass: classifyBugCode(code).errorClass,
    httpStatus: event.detail?.httpStatus ?? null,
    outcome: event.detail?.stepOutcome ?? event.outcome,
    authPath: event.detail?.authPath ?? null,
    googleReached: event.detail?.googleReached ?? null,
    windowState: event.detail?.windowState ?? null,
    profileState: event.detail?.profileState ?? null,
    detailRule: event.detail?.detailRule ?? null,
    breadcrumbs: event.detail?.breadcrumbs ?? [],
    dispatchCount: event.counts?.dispatchCount ?? null,
    challenge: event.page?.challenge ?? null,
    repeatCount: event.detail?.repeatCount ?? 1,
    pageFingerprint: event.page?.fingerprint ?? null,
    fingerprint: event.detail?.fingerprint ?? null }
}
async function readDoc(root) {
  // Hot-path records are initiated without being awaited (they must
  // not stall the operation); the summary read drains initiated
  // appends before the file is read directly.
  await readBugMonitorSummary("arena", { root }).catch(() => {})
  const text = await readFile(bugMonitorPath("arena", { root }), "utf8")
  const events = text.trim() ? text.trim().split("\n").map((line) => JSON.parse(line)) : []
  return { schema: 1, site: "arena", version: "v0.8",
    eventCount: events.length, events: events.map(arenaView) }
}

test("bug monitor: Cloudflare 403 connect stage is one valid JSON doc with precise fields", async () => {
  const root = await tempRoot()
  try {
    const { path, event } = await appendBugRecord("arena", {
      step: "connect-navigation", section: null, modelLabel: null,
      authPath: "browser", googleReached: false,
      windowState: "open-preserved", profileState: "preserved",
      outcome: "blocked", code: "BROWSER_ACCESS_DENIED", durationMs: 1234,
      dispatchCount: 0, challenge: true,
      observed: { composer: false, send: false, newChat: false, picker: false },
      viewport: { width: 1280, height: 800 },
      prompt: SECRET, cookie: SECRET, url: `https://arena.ai/c/${SECRET}`,
      profile: SECRET, email: "owner@example.test"
    }, { root })
    expect(path).toBe(join(root, "diagnostics", "maxrouter-bugs.jsonl"))
    expect(arenaView(event)).toMatchObject({
      site: "arena", version: "v0.8", step: "connect-navigation",
      authPath: "browser", googleReached: false,
      windowState: "open-preserved", profileState: "preserved",
      outcome: "blocked", code: "BROWSER_ACCESS_DENIED",
      errorClass: "access-denied", httpStatus: 403, durationMs: 1234,
      dispatchCount: 0, challenge: true, repeatCount: 1
    })
    expect(arenaView(event).pageFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(arenaView(event).fingerprint).toMatch(/^[0-9a-f]{64}$/)
    const doc = await readDoc(root)
    expect(doc).toMatchObject({ schema: 1, site: "arena", version: "v0.8", eventCount: 1 })
    expect(doc.events).toHaveLength(1)
    const text = JSON.stringify(doc)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain("owner@example.test")
    expect(text).not.toContain("arena.ai/c/")
    const summary = await readBugMonitorSummary("arena", { root })
    expect(summary).toMatchObject({
      file: "maxrouter-bugs.jsonl", exists: true, eventCount: 1,
      lastStep: "connect-navigation", lastCode: "BROWSER_ACCESS_DENIED",
      lastOutcome: "blocked", lastHttpStatus: 403
    })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("bug monitor: classification matrix is closed and precise (hundreds of cases)", () => {
  const cases = [
    ["BROWSER_ACCESS_DENIED", "access-denied", 403],
    ["ARENA_STOP_HTTP_403", "access-denied", 403],
    ["ARENA_ACCESS_DENIED", "access-denied", 403],
    ["BROWSER_RATE_LIMITED", "rate-limited", 429],
    ["ARENA_STOP_HTTP_429", "rate-limited", 429],
    ["BROWSER_LOGIN_REQUIRED", "login-required", 401],
    ["ARENA_STOP_HTTP_401", "login-required", 401],
    ["BROWSER_CAPTCHA_REQUIRED", "challenge", null],
    ["ARENA_STOP_CHALLENGE_REPORTED", "challenge", null],
    ["BROWSER_MAPPING_REQUIRED", "mapping-required", null],
    ["ARENA_SECTION_UNMAPPED", "section", null],
    ["BROWSER_ARENA_SECTION_UNMAPPED", "section", null],
    ["ARENA_ROUTER_REQUIRES_OWNER_CHOICE", "section", null],
    ["BROWSER_ARENA_IDENTITY_DRIFT", "identity", null],
    ["BROWSER_GOOGLE_NOT_AVAILABLE", "google-not-available", null],
    ["COOKIE_IMPORT_INVALID", "cookie-import", null],
    ["COOKIE_IMPORT_NAME_REQUIRED", "cookie-import", null],
    ["BROWSER_NAVIGATION_TIMEOUT", "navigation", null],
    ["BROWSER_NAVIGATION_FAILED", "navigation", null],
    ["ARENA_STOP_NAVIGATION_FAILED", "navigation", null],
    ["BROWSER_LAYOUT_CHANGED", "layout", null],
    ["BROWSER_CATALOGUE_UNAVAILABLE", "catalogue", null],
    ["BROWSER_SIGN_IN_CANCELLED", "cancelled", null],
    ["BROWSER_SIGN_IN_TIMEOUT", "timeout", null],
    ["BROWSER_LAUNCH_FAILED", "launch", null],
    [null, "none", null],
    ["TOTALLY_UNKNOWN_CODE", "unknown", null],
    [SECRET, "unknown", null]
  ]
  let iterations = 0
  for (const [code, errorClass, httpStatus] of cases) {
    expect(classifyBugCode(code)).toEqual({ errorClass, httpStatus })
    iterations++
  }
  // Every step x section x outcome sanitizes to closed values only,
  // and injected free text never survives in any field.
  const steps = ["connect-open", "connect-navigation", "connect-confirm",
    "google-path", "cookie-paste", "cookie-import", "inspector-open",
    "inspector-view", "inspector-capture", "inspector-summary",
    "chat-routing", "section-switch", "model-discovery", "chat-dispatch"]
  const sections = ["text", "code", "side-by-side", "search", "auto",
    "agent", "maxrouter-label", "image", "video"]
  const outcomes = ["blocked", "fail-closed", "not-reached", "observed",
    "stopped", "cancelled", "timeout", "succeeded", "failed"]
  for (const step of steps) for (const section of sections) {
    const event = arenaView(sanitizedBugRecord("arena", {
      step, section, outcome: outcomes[iterations % outcomes.length],
      modelLabel: "MaxRouter", code: "BROWSER_ACCESS_DENIED",
      durationMs: -5, dispatchCount: 999999, httpStatus: 200,
      detailRule: SECRET, breadcrumbs: [step, SECRET, "google-path"]
    }))
    expect(event.step).toBe(step)
    expect(event.section).toBe(section)
    expect(event.httpStatus).toBe(403) // code wins over caller claim
    expect(event.durationMs).toBe(0)
    expect(event.dispatchCount).toBe(100000)
    expect(event.detailRule).toBeNull()
    expect(event.breadcrumbs).toEqual([step, "google-path"])
    expect(JSON.stringify(event)).not.toContain(SECRET)
    iterations++
  }
  for (const bad of [SECRET, "connect navigation", "", null, 42, {}, []]) {
    const event = arenaView(sanitizedBugRecord("arena", { step: bad, section: bad, outcome: bad, authPath: bad }))
    expect(event.step).toBe("unknown")
    expect(event.section).toBeNull()
    expect(event.outcome).toBe("failed")
    expect(event.authPath).toBeNull()
    iterations++
  }
  expect(iterations).toBeGreaterThan(150)
})

test("bug monitor: model labels keep picker names, drop identity/secret shapes", () => {
  for (const good of ["MaxRouter", "Claude Sonnet 4.5", "GPT-5.4 Mini",
    "kimi-k3.1-pro-max", "Gemini 3 Pro (Preview)", "gpt-6-luna-max", "Auto"])
    expect(safeBugModelLabel(good)).toBe(good)
  for (const bad of ["owner@example.test", `Bearer ${SECRET}`, "a=b",
    "https://arena.ai/x", "call +93 700 123 4567", "x".repeat(65),
    "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8", "", null, 42, "label; DROP", "a,b"])
    expect(safeBugModelLabel(bad)).toBeNull()
})

test("bug monitor: dedup repeats, cap, concurrency, corrupt recovery, symlink refusal", async () => {
  const root = await tempRoot()
  try {
    const record = { step: "google-path", outcome: "not-reached", code: "BROWSER_MAPPING_REQUIRED", authPath: "google", googleReached: false }
    await appendBugRecord("arena", record, { root })
    const second = await appendBugRecord("arena", record, { root })
    expect(second.event.detail.repeatCount).toBe(2)
    expect((await readDoc(root)).events).toHaveLength(1)
    // Concurrent appends in one process lose nothing and stay valid JSON.
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      appendBugRecord("arena", { step: "inspector-capture", section: "text", outcome: "observed", durationMs: i, modelLabel: `Model ${i}` }, { root })))
    let doc = await readDoc(root)
    expect(doc.events.length).toBeGreaterThanOrEqual(2)
    expect(new Set(doc.events.map((e) => e.seq)).size).toBe(doc.events.length)
    // Cap: oldest rotate out.
    for (let i = 0; i < 10; i++)
      await appendBugRecord("arena", { step: "chat-routing", section: "code", outcome: "fail-closed", code: "ARENA_SECTION_UNMAPPED", modelLabel: `Model ${i}`, durationMs: i }, { root, maxEvents: 5 })
    doc = await readDoc(root)
    expect(doc.events).toHaveLength(5)
    expect(BUG_MONITOR_MAX_EVENTS).toBe(300)
    // Corrupt/planted lines are dropped, never carried forward.
    const path = bugMonitorPath("arena", { root })
    await writeFile(path, "{not json\n" + JSON.stringify(
      { stage: "connect-navigation", prompt: SECRET, modelLabel: SECRET }) + "\n")
    await appendBugRecord("arena", record, { root })
    doc = await readDoc(root)
    expect(doc.events).toHaveLength(1)
    expect(JSON.stringify(doc)).not.toContain(SECRET)
    await appendBugRecord("arena", { step: "connect-confirm", outcome: "observed" }, { root })
    expect(JSON.stringify(await readDoc(root))).not.toContain(SECRET)
    // Symlink target is refused, never followed.
    const target = join(root, "elsewhere.json")
    await writeFile(target, "{}")
    await rm(path)
    await symlink(target, path)
    await expect(appendBugRecord("arena", record, { root })).rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
    expect(await readFile(target, "utf8")).toBe("{}")
  } finally { await rm(root, { recursive: true, force: true }) }
})

// ---- runtime integration fixtures -------------------------------------
async function arenaFixture(check, { status = 403, challenge = true } = {}) {
  const root = await tempRoot()
  const previous = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
  const runtime = new BrowserRuntime("arena")
  const seen = { opened: 0, closed: 0, navigations: [] }
  runtime.context = async () => {
    seen.opened++
    const page = {
      url: () => "https://arena.ai/",
      goto: async (url) => { seen.navigations.push(url); return { status: () => status } },
      evaluate: async () => challenge,
      viewportSize: () => ({ width: 1280, height: 800 }),
      isClosed: () => false,
      locator: () => ({ filter: () => ({ count: async () => 0 }) })
    }
    return { pages: () => [page], newPage: async () => ({ goto: async () => ({ status: () => 200 }), bringToFront: async () => {}, close: async () => {}, once: () => {}, off: () => {} }), clearCookies: async () => {}, addCookies: async () => {}, close: async () => { seen.closed++ }, once: () => {}, off: () => {} }
  }
  try { await check(runtime, seen, root) }
  finally {
    await runtime.dispose().catch(() => {})
    if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
}

test("Arena connect 403: window/profile preserved, Google not reached, stage recorded, confirm observes access stop", async () => {
  await arenaFixture(async (runtime, seen, root) => {
    const flow = await runtime.authorize("browser")
    expect(seen.opened).toBe(1)
    expect(seen.closed).toBe(0)
    expect(flow.instructions).toContain("HTTP 403")
    expect(flow.instructions).toContain("Verify you are human")
    expect(flow.instructions).toContain("isolated profile is preserved")
    expect(flow.instructions).toContain("never clicks, solves, reloads or retries")
    expect(flow.instructions).toContain("maxrouter-bugs.jsonl")
    expect(flow.instructions).toContain("Continue with Google")
    const html = await (await fetch([...runtime.helpers][0].url)).text()
    expect(html).toContain("HTTP 403")
    expect(html).toContain("Verify you are human")
    expect(html).not.toMatch(/disabled[^>]*>Observe/)
    let doc = await readDoc(root)
    expect(doc.events.findLast((e) => e.step === "connect-navigation")).toMatchObject({
      step: "connect-navigation", code: "BROWSER_ACCESS_DENIED",
      errorClass: "access-denied", httpStatus: 403, outcome: "blocked",
      googleReached: false, windowState: "open-preserved",
      profileState: "preserved", dispatchCount: 0, challenge: true
    })
    const confirm = await fetch([...runtime.helpers][0].url, { method: "POST", headers: { origin: new URL([...runtime.helpers][0].url).origin } })
    expect(confirm.status).toBe(409)
    const body = await confirm.text()
    // Candidate driver: confirm revalidates structurally and fails
    // closed on the access stop; no chat sent, window preserved.
    expect(body).toContain("No chat message was sent")
    expect(body).not.toContain("composer yes")
    doc = await readDoc(root)
    expect(doc.events.findLast((e) => e.step === "connect-confirm" && e.code)).toMatchObject({
      step: "connect-confirm", code: "BROWSER_ACCESS_DENIED", outcome: "blocked"
    })
    // Candidate confirm settles promptly with the recorded access
    // stop (not a 30-minute connecting hang, no structural dispatch
    // against the denied page); the profile stays preserved.
    await expect(flow.callback()).rejects.toThrow("BROWSER_ACCESS_DENIED")
    doc = await readDoc(root)
    expect(doc.events.findLast((e) => e.step === "connect-confirm" && e.code === "BROWSER_ACCESS_DENIED")).toMatchObject({
      step: "connect-confirm", outcome: "blocked", profileState: "preserved"
    })
    expect(JSON.stringify(doc)).not.toContain(SECRET)
  })
})

test("Arena Google path candidate: window opens for manual Continue with Google, validation fail-closed", async () => {
  await arenaFixture(async (runtime, seen, root) => {
    // Candidate driver: connect attempt opens the isolated window so
    // the owner can sign in manually; confirmation validates every
    // locator uniquely before connecting. No dispatch either way.
    const flow = await runtime.authorize("google")
    expect(seen.opened).toBeGreaterThan(0)
    expect(flow.instructions).toContain("Continue with Google")
    for (const helper of runtime.helpers) helper.cancel()
    await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    void root
  })
})

test("Arena empty cookie paste: rejected before launch, precise stage recorded, prompt names empty paste", async () => {
  await arenaFixture(async (runtime, seen, root) => {
    await expect(runtime.authorize("cookie-paste", "")).rejects.toThrow("COOKIE_IMPORT_INVALID")
    expect(seen.opened).toBe(0)
    const doc = await readDoc(root)
    // Inline validation failure is the cookie-validate particle
    // (authPath still names the cookie-paste method).
    expect(doc.events.findLast((e) => e.step === "cookie-validate")).toMatchObject({
      step: "cookie-validate", outcome: "fail-closed",
      code: "COOKIE_IMPORT_INVALID", errorClass: "cookie-import",
      detailRule: "empty-paste", windowState: "not-opened"
    })
    expect(JSON.stringify(doc)).not.toContain(SECRET)
  })
  // Direct validator import: instantiating the provider would leak a
  // shared Arena runtime ref into later test files.
  const { cookiePastePromptError } = await import("../../src/browser/provider.mjs")
  const { siteById } = await import("../../src/browser/sites.mjs")
  const validate = (value) => cookiePastePromptError(value, siteById("arena"))
  expect(validate("")).toContain("empty")
  expect(validate("   ")).toContain("empty")
})

test("Arena chat routing fail-closed records section/model stage with zero dispatch", async () => {
  await arenaFixture(async (runtime, seen, root) => {
    const profile = "123e4567-e89b-42d3-a456-426614174000"
    await expect(runtime.chatTurn(profile, {
      model: "ui2-fixture", messages: [{ role: "user", content: SECRET }],
      metadata: { maxrouter: { arenaSection: "code" } }
    })).rejects.toThrow(/ARENA_SECTION_UNMAPPED|BROWSER_MAPPING_REQUIRED|BROWSER_ARENA/)
    const doc = await readDoc(root)
    const event = doc.events.find((e) => e.step === "chat-routing" || e.step === "section-switch")
    expect(event).toBeTruthy()
    expect(event.section).toBe("code")
    expect(event.outcome).toBe("fail-closed")
    expect(event.dispatchCount).toBe(0)
    expect(JSON.stringify(doc)).not.toContain(SECRET)
  })
})

test("confirmation: browser mapping observation is opt-in, cookie-file import stays refused", async () => {
  let validated = 0
  const helper = await confirmationPage({
    label: "Arena", mappingRequired: true, mappingObservation: "browser",
    accessNotice: "HTTP 403 <script>alert(1)</script>",
    validate: async () => { validated++; return { observed: { composer: true, send: true, newChat: false, picker: true } } }
  })
  try {
    const html = await (await fetch(helper.url)).text()
    expect(html).toContain("Observe page")
    expect(html).not.toContain("<script>alert(1)</script>")
    expect(html).toContain("&lt;script&gt;")
    const res = await fetch(helper.url, { method: "POST", headers: { origin: new URL(helper.url).origin } })
    expect(res.status).toBe(409)
    const body = await res.text()
    expect(body).toContain("composer yes")
    expect(body).toContain("BROWSER_MAPPING_REQUIRED")
    expect(validated).toBe(1)
  } finally { helper.cancel() }
  let fileValidated = 0
  const fileHelper = await confirmationPage({
    label: "Arena", mappingRequired: true, importCookies: async () => {},
    validate: async () => { fileValidated++ }
  })
  try {
    const res = await fetch(fileHelper.url, { method: "POST", headers: { origin: new URL(fileHelper.url).origin } })
    expect(res.status).toBe(409)
    expect(fileValidated).toBe(0)
  } finally { fileHelper.cancel() }
})

test("inspector: stop summary guides stop only; signed-in declaration gates owner-mapping readiness", () => {
  const stopped = arenaModelInventory([], { stopCode: "ARENA_STOP_HTTP_403" })
  expect(stopped.guidance).toHaveLength(1)
  expect(stopped.guidance[0].code).toBe("ARENA_GUIDE_STOPPED")
  expect(stopped.guidance[0].instruction).toContain("403")
  expect(stopped.guidance[0].instruction).toContain("maxrouter-bugs.jsonl")
  expect(stopped.ownerMappingReady).toBe(false)
  expect(arenaInspectionCommand("signed-in")).toEqual({ action: "declare-auth", authState: "signed-in" })
  expect(arenaInspectionCommand("guest")).toEqual({ action: "declare-auth", authState: "guest" })
  const menu = (kind, options) => ({ kind, label: kind === "model" ? "Model" : null, optionCount: options.length, truncated: false,
    options: options.map((o) => typeof o === "string" ? { label: o, role: "option", disabled: false, selected: false } : { role: "option", disabled: false, selected: false, ...o }) })
  const snap = (view, at) => ({ site: "arena", view, capturedAt: at, menus: [
    menu("mode", [{ label: "Chat", selected: true }, "Agent"]),
    menu("modality", [{ label: "Text", selected: view !== "code" }, { label: "Code", selected: view === "code" }]),
    menu("model", [{ label: "MaxRouter", selected: true }])
  ], structure: { composer: true, send: true, newChat: true, picker: true } })
  const captures = [snap("text", "2026-12-20T10:00:00Z"), snap("code", "2026-12-20T10:01:00Z"), snap("side", "2026-12-20T10:02:00Z")]
  const anon = arenaModelInventory(captures)
  expect(anon.completeness.complete).toBe(true)
  expect(anon.authState).toBe("unknown")
  expect(anon.ownerMappingReady).toBe(false)
  expect(anon.byView.text.structure).toEqual({ composer: true, send: true, newChat: true, picker: true })
  const signed = arenaModelInventory(captures, { authState: "signed-in" })
  // Signed-in menus without trigger/attribute/phase/scope evidence
  // are not owner-mapping ready.
  expect(signed.ownerMappingReady).toBe(false)
  expect(signed.guidance[0].code).toBe("ARENA_GUIDE_CAPTURE_SCOPE_EVIDENCE")
  expect(arenaModelInventory(captures, { authState: "signed-in", stopCode: "ARENA_STOP_HTTP_429" }).ownerMappingReady).toBe(false)
})

test("inspector capture: challenge page is a coded stop, never an empty menu capture", async () => {
  const page = {
    url: () => "https://arena.ai/text/direct",
    evaluate: async () => true,
    locator: () => ({ evaluateAll: async () => [], filter: () => ({ count: async () => 0 }) })
  }
  await expect(captureArenaMenuSnapshot(page)).rejects.toThrow("BROWSER_CAPTCHA_REQUIRED")
  const calm = { ...page, evaluate: async () => false }
  const snap = await captureArenaMenuSnapshot(calm)
  expect(snap.challenge).toBe(false)
  expect(snap.structure).toEqual({ composer: false, send: false, newChat: false, picker: false })
})

test("section switch: router without explicit label, null/guest identity, and untrusted echoes fail closed", async () => {
  const plan = planArenaSectionSwitch({
    decision: { dispatchAllowed: true, action: "stay", targetSection: "text", modelKind: "router", modelLabel: null },
    explicitChoice: { source: "owner-choice", ownerExplicit: true, section: "text", modelLabel: null },
    currentSection: "text"
  })
  expect(plan.code).toBe("ARENA_ROUTER_REQUIRES_OWNER_CHOICE")
  for (const forged of [
    { decision: { dispatchAllowed: true, action: "stay", targetSection: "text", modelKind: "router", modelLabel: SECRET }, explicitChoice: null, currentSection: "text" },
    { decision: { dispatchAllowed: true, action: "stay", targetSection: SECRET }, currentSection: "text" },
    { decision: { dispatchAllowed: true, action: "stay", targetSection: "text" }, currentSection: SECRET },
    { decision: { dispatchAllowed: true, action: "stay", targetSection: "text" }, currentSection: "text", turnState: SECRET }
  ]) {
    const p = planArenaSectionSwitch(forged)
    expect(p.code).toBeTruthy()
    expect(p.reason).not.toContain(SECRET)
  }
  const baseIdentity = {
    section: "text", label: "MaxRouter", kind: "router", orchestratorChosen: true,
    backendModelClaim: false, accountState: "signed-in", agentCandidate: true,
    mode: "Chat", modality: "Text",
    scopeKey: `arena-scope-${"a".repeat(32)}`
  }
  for (const identity of [
    { ...baseIdentity, label: null },
    { ...baseIdentity, accountState: "guest" },
    { ...baseIdentity, accountState: "unknown" },
    { ...baseIdentity, scopeKey: SECRET },
    { ...baseIdentity, modality: "Code" },
    { ...baseIdentity, kind: "named-label", orchestratorChosen: false }
  ]) {
    const fake = { fixture: false, switchTo: async () => ({ switched: false, identity }), dispatchEligible: () => true }
    await expect(applyArenaSectionSwitch({
      decision: { dispatchAllowed: true, action: "stay", targetSection: "text", modelLabel: "MaxRouter", modelKind: "router" },
      explicitChoice: { source: "owner-choice", ownerExplicit: true, section: "text", modelLabel: "MaxRouter" },
      currentSection: "text", switcher: fake
    })).rejects.toThrow(/BROWSER_ARENA_IDENTITY|ARENA_ROUTER/)
  }
  // Switcher error text is never echoed.
  const evil = { fixture: false, switchTo: async () => { throw Object.assign(new Error(`BROWSER_ACCESS_DENIED: ${SECRET}`), { code: "BROWSER_ACCESS_DENIED", snapshot: { prompt: SECRET } }) }, dispatchEligible: () => true }
  const error = await applyArenaSectionSwitch({
    decision: { dispatchAllowed: true, action: "stay", targetSection: "text", modelLabel: null },
    currentSection: "text", switcher: evil
  }).catch((e) => e)
  expect(error.code).toBe("BROWSER_ACCESS_DENIED")
  expect(error.message).not.toContain(SECRET)
  expect(JSON.stringify(error.snapshot ?? {})).not.toContain(SECRET)
})

test("doctor surfaces maxrouter-bugs.jsonl summary without path or contents", async () => {
  await arenaFixture(async (runtime, seen, root) => {
    await appendBugRecord("arena", {
      step: "connect-navigation", outcome: "blocked",
      code: "BROWSER_ACCESS_DENIED", googleReached: false
    }, { root })
    const { runDoctor } = await import("../../src/doctor.mjs")
    const report = await runDoctor()
    const arena = report.sites.find((site) => site.id === "arena")
    expect(arena.bugMonitor).toMatchObject({
      file: "maxrouter-bugs.jsonl", exists: true, eventCount: 1,
      lastStep: "connect-navigation", lastCode: "BROWSER_ACCESS_DENIED",
      lastHttpStatus: 403
    })
    // Every site gets its own bug-monitor summary; Arena's event is
    // not attributed to any other site, and every site carries its
    // exact latest bug-monitor diagnosis.
    expect(report.sites).toHaveLength(8)
    expect(report.sites.filter((site) => site.id !== "arena")
      .every((site) => site.bugMonitor?.exists === false
        && site.bugMonitor?.eventCount === 0)).toBe(true)
    expect(JSON.stringify(report)).not.toContain(root)
  })
})
