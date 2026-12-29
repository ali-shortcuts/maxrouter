import { test, expect } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { chmod, link, mkdtemp, readFile, rm, stat, symlink, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBugEvent, bugMonitorPaths, bugMonitorSummary, classifyBugCode,
  classifyBugError, exportBugMonitor, readBugMonitorSummary,
  sanitizedBugRecord, sanitizeBugEvent, sanitizeTurnEvent
} from "../../src/browser/bug-monitor.mjs"

const SITES = ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"]
async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bugs-hard-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test("exact diagnosis: HTTP/challenge/quota/terms/uncertain/guard codes classify precisely on every site", () => {
  const cases = [
    ["BROWSER_HTTP_401", "login-required", 401, "manual"],
    // ae3ddcde (cycle 51): access-denied can surface after
    // dispatch, so unknown dispatch on a chat turn drops manual
    // resend safety to unknown, like 418/429 below. The bare
    // classifier retrySafety stays manual (asserted below).
    ["ARENA_STOP_HTTP_403", "access-denied", 403, "unknown"],
    // Cycle 16 U4: chat failure with unknown dispatch drops
    // manual resend safety to unknown (do-not-resend next action).
    ["BROWSER_HTTP_418", "site-refused", 418, "unknown"],
    ["BROWSER_HTTP_429", "rate-limit", 429, "unknown"],
    ["ARENA_STOP_HTTP_5XX", "site-error", null, "unknown"],
    ["BROWSER_HTTP_503", "site-error", 503, "unknown"],
    ["BROWSER_CHALLENGE_REQUIRED", "human-required", null, "manual"],
    ["BROWSER_GUEST_QUOTA_EXCEEDED", "quota-login", null, "manual"],
    ["BROWSER_TERMS_REQUIRED", "terms-required", null, "manual"],
    ["BROWSER_TURN_UNCERTAIN", "uncertain", null, "unsafe"],
    ["BROWSER_AMBIGUOUS_RESPONSE", "uncertain", null, "unsafe"],
    ["BROWSER_TOOL_PROSE_ACTION_CLAIM", "guard", null, "unknown"],
    ["BROWSER_TOOL_MARKER_DRIFT", "guard", null, "unknown"],
    ["MODEL_TEST_COMPLETION_UNSTABLE", "model-test", null, "unknown"]
  ]
  for (const site of SITES) for (const [code, klass, http, retry] of cases) {
    const event = sanitizeBugEvent({ site, operation: "chat", outcome: "failed", error: new Error(code) })
    expect(event.site).toBe(site)
    expect(event.error).toMatchObject({ class: klass, code })
    expect(event.detail.httpStatus ?? null).toBe(http)
    expect(event.retry.safety).toBe(retry)
    expect(event.retry.automaticRetry).toBe(false)
  }
  // The two classifiers must not disagree on the shared taxonomy.
  expect(classifyBugCode("BROWSER_HTTP_503")).toEqual({ errorClass: "site-error", httpStatus: 503 })
  expect(classifyBugCode("BROWSER_GUEST_QUOTA_EXCEEDED").errorClass).toBe("quota-login")
  expect(classifyBugCode("BROWSER_TERMS_REQUIRED").errorClass).toBe("terms-required")
  expect(classifyBugError(new Error("ARENA_STOP_HTTP_403"))).toMatchObject({ class: "access-denied", retrySafety: "manual" })
  // Caller-claimed httpStatus never overrides the code-derived status.
  const clash = sanitizeBugEvent({ site: "arena", outcome: "failed",
    error: new Error("BROWSER_RATE_LIMITED"), detail: { httpStatus: 200, code: "BROWSER_ACCESS_DENIED" } })
  expect(clash.detail.httpStatus).toBe(429)
})

test("outcome/retry coherence: an error is never a success and a dispatched turn is never resendable", () => {
  const uncertain = sanitizeBugEvent({ site: "duckai", operation: "chat", outcome: "succeeded",
    error: new Error("BROWSER_TURN_UNCERTAIN"), retry: { dispatched: true, safety: "manual" } })
  expect(uncertain.outcome).toBe("uncertain")
  expect(uncertain.retry.safety).toBe("unsafe")
  const limited = sanitizeBugEvent({ site: "g4f", operation: "chat", outcome: "started",
    error: new Error("BROWSER_RATE_LIMITED") })
  expect(limited.outcome).toBe("blocked")
  const dispatched = sanitizeBugEvent({ site: "gemma", operation: "chat", outcome: "failed",
    error: new Error("BROWSER_UI_TIMEOUT"), retry: { dispatched: true, safety: "manual" } })
  expect(dispatched.retry.safety).toBe("unsafe")
  const safeUnknown = sanitizeBugEvent({ site: "t3-chat", operation: "chat", outcome: "failed",
    retry: { dispatched: null, safety: "safe" } })
  expect(safeUnknown.retry.safety).toBe("unknown")
  const done = sanitizeBugEvent({ site: "duckai", operation: "chat", outcome: "succeeded",
    retry: { dispatched: true, safety: "safe" } })
  expect(done.retry.safety).toBe("not-applicable")
  const notSent = sanitizeBugEvent({ site: "askai", operation: "discovery", outcome: "failed",
    error: new Error("BROWSER_MAPPING_REQUIRED"), retry: { dispatched: false, safety: "safe" } })
  expect(notSent.retry.safety).toBe("manual") // mapping must be fixed first, not a plain resend
})

test("redaction: provider/mode/buttons get the same strict label rules as model labels", () => {
  const bad = ["Ali 09123456789", "call +93 70 123 4567", "1234 5678 9012 3456",
    "AIzaSyA1234567890abcdefghij", "xai-abcdefghijklmnop1234",
    "duck.ai/chat/abc123", "aGVsbG8td29ybGQtdGhpcw", "Ab3dEf6hIjKlMnOpQrStUv"]
  for (const value of bad) {
    const event = sanitizeBugEvent({ site: "arena",
      model: { label: value, provider: value, mode: value, modality: value },
      detail: { buttons: [value] } })
    expect(event.model.label).toBeNull()
    expect(event.model.provider).toBeNull()
    expect(event.model.mode).toBeNull()
    expect(event.detail.buttons ?? []).toEqual([])
    expect(JSON.stringify(event)).not.toContain(value)
  }
  const good = sanitizeBugEvent({ site: "arena",
    model: { label: "Max Router", provider: "OpenAI", mode: "Web Search", modality: "Text" },
    detail: { buttons: ["Ask followup", "Like"] } })
  expect(good.model).toMatchObject({ label: "Max Router", provider: "OpenAI", mode: "Web Search" })
  expect(good.detail.buttons).toEqual(["Ask followup", "Like"])
  // Stage cannot smuggle a secret word through the connect- prefix.
  expect(sanitizeBugEvent({ stage: "connect-cookie-token" }).stage).toBe("unknown")
  expect(sanitizeBugEvent({ stage: "connect-browser" }).stage).toBe("connect-browser")
})

test("Arena evidence gaps: route/phase/from-to/terms/counts survive; raw paths do not", () => {
  const event = sanitizedBugRecord("arena", {
    step: "section-switch", section: "text", outcome: "succeeded",
    route: "text", phase: "section-switch", fromSection: "code", toSection: "text",
    counts: { composer: 1, assistant: 2, modelOptions: 20, stop: 0, termsDialog: 0, followUp: 1, messageActions: 3 },
    dispatchCount: 0
  })
  expect(event.detail).toMatchObject({ route: "text", phase: "section-switch",
    fromSection: "code", toSection: "text" })
  expect(event.page.counts).toMatchObject({ modelOptions: 20, followUp: 1, messageActions: 3 })
  const terms = sanitizedBugRecord("arena", {
    step: "terms-gate", section: "text", outcome: "blocked", code: "BROWSER_TERMS_REQUIRED",
    route: "text", phase: "terms-gate", termsGate: true, termsOutcome: "blocked",
    counts: { composer: 1, termsDialog: 1, stop: 0 }, dispatchCount: 0
  })
  expect(terms.stage).toBe("terms-gate")
  expect(terms.outcome).toBe("blocked")
  expect(terms.error.class).toBe("terms-required")
  expect(terms.detail).toMatchObject({ diagnosis: "terms-gate", termsGate: true, termsOutcome: "blocked" })
  expect(terms.page.counts.termsDialog).toBe(1)
  expect(terms.retry).toMatchObject({ safety: "manual", dispatched: false, automaticRetry: false })
  const raw = sanitizedBugRecord("arena", { step: "section-switch", outcome: "succeeded",
    route: "/text?token=secretvalue", phase: "secret phase" })
  expect(JSON.stringify(raw)).not.toContain("secretvalue")
  expect(raw.detail.route ?? null).toBeNull()
  const turn = sanitizeTurnEvent({ site: "arena", step: "terms-seen", outcome: "challenge",
    diagnosis: "terms-gate", route: "text", phase: "terms-gate", termsGate: true })
  expect(turn.stage).toBe("terms-seen")
  expect(turn.outcome).toBe("blocked")
  expect(turn.detail).toMatchObject({ diagnosis: "terms-gate", route: "text", termsGate: true })
})

test("guard detail: Persian/English fake completion and marker drift are recorded coded, never as text", () => {
  const fa = sanitizeBugEvent({ site: "gemma", operation: "tool-loop", outcome: "failed",
    error: Object.assign(new Error("BROWSER_TOOL_PROSE_ACTION_CLAIM"), {
      guardDecision: { action: "stop", reason: "prose-action-claim", attempt: 3,
        claims: [{ category: "completion", language: "fa" }, { category: "action", language: "fa" }] } }) })
  expect(fa.error.class).toBe("guard")
  expect(fa.detail.guard).toMatchObject({ reason: "prose-action-claim", action: "stop",
    language: "fa", claimCategory: "completion", attempt: 3 })
  const drift = sanitizeBugEvent({ site: "duckai", operation: "tool-loop", outcome: "failed",
    error: Object.assign(new Error("BROWSER_TOOL_MARKER_DRIFT"), {
      guardDecision: { action: "repair", reason: "marker-drift", attempt: 1,
        drift: { kinds: ["lowercase-marker", "SECRET_KIND", "fenced-envelope"] } } }) })
  expect(drift.detail.guard).toMatchObject({ reason: "marker-drift", action: "repair",
    driftKinds: ["lowercase-marker", "fenced-envelope"] })
  expect(JSON.stringify(drift)).not.toContain("SECRET_KIND")
})

test("summary/doctor: latest diagnosis per site for all eight, integrity counts, no last-10 blindness", async () => {
  await withRoot(async (root) => {
    for (const site of SITES)
      await appendBugEvent({ site, operation: "chat", stage: "send-and-wait", outcome: "failed",
        error: new Error(site === "arena" ? "BROWSER_TERMS_REQUIRED" : "BROWSER_RATE_LIMITED"),
        retry: { dispatched: false }, detail: { diagnosis: site === "arena" ? "terms-gate" : "site-http-refusal" } }, { root })
    // Push the eight out of the global latest-10 window.
    for (let i = 0; i < 15; i++)
      await appendBugEvent({ site: "duckai", operation: "discovery", stage: "catalogue", outcome: "succeeded" }, { root })
    const summary = await bugMonitorSummary({ root })
    for (const site of SITES) {
      expect(summary.latestBySite[site]).toMatchObject({ site })
      const perSite = await readBugMonitorSummary(site, { root })
      expect(perSite.exists).toBe(true)
      expect(perSite.eventCount).toBeGreaterThan(0)
      expect(perSite.lastStep).not.toBeNull()
    }
    expect(summary.latestBySite.arena).toMatchObject({ errorCode: "BROWSER_TERMS_REQUIRED",
      diagnosis: "terms-gate", retrySafety: "manual" })
    expect(summary.byDiagnosis["terms-gate"]).toBe(1)
    expect(summary.byRetrySafety.manual).toBeGreaterThan(0)
    expect(summary.integrity).toMatchObject({ droppedLines: 0, oversized: false })
  })
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(paths.events, `{"prompt":"secret"}\nnot-json\n`)
    const summary = await bugMonitorSummary({ root })
    expect(summary.totals.events).toBe(0)
    expect(summary.integrity.droppedLines).toBe(2)
    const exported = await exportBugMonitor({ root })
    // 3164cce2 (sprint86 U5/M34-7): export quarantines the
    // corrupt original instead of destroying it; the summary
    // then describes the clean compacted file (droppedLines 0)
    // with the quarantined evidence named beside it.
    expect(exported.summary.integrity.droppedLines).toBe(0)
    expect(exported.summary.integrity.quarantinedLines).toBe(2)
    expect(exported.summary.integrity.quarantinedFile)
      .toContain(".quarantine-")
    expect(await readFile(paths.events, "utf8")).toBe("")
  })
  // 23 sequential appendBugEvent calls (lock + fsync each)
  // measured 2201ms isolated on exact HEAD 0a6fb0b7 and
  // timed out at the 5000ms default under 20-file group
  // load (slice3c2 group 221-240); budget only, no
  // assertion or product bound changed.
}, 30000)

test("filesystem: world-readable file is tightened, hardlink and symlinked summary refused", async () => {
  // Mode tightening is POSIX-only (Windows mode bits do not describe
  // ACLs); hardlink/symlink refusal runs on every platform, Windows
  // included: NTFS maintains the link count and stat.nlink surfaces
  // it, so gating the check off on win32 (the PR #108 failure) let a
  // hardlinked events file be appended through into its victim.
  if (process.platform !== "win32") await withRoot(async (root) => {
    await appendBugEvent({ site: "duckai", operation: "chat", stage: "send-and-wait", outcome: "succeeded" }, { root })
    const paths = bugMonitorPaths({ root })
    await chmod(paths.events, 0o644)
    await appendBugEvent({ site: "duckai", operation: "chat", stage: "send-and-wait", outcome: "succeeded" }, { root })
    expect((await stat(paths.events)).mode & 0o777).toBe(0o600)
  })
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    const victim = join(root, "victim.txt")
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(victim, "keep")
    await link(victim, paths.events)
    // Precondition, asserted so a runtime that under-reports the
    // link count fails by name here instead of looking like a
    // product refusal gap below.
    expect((await stat(paths.events)).nlink).toBeGreaterThan(1)
    await expect(appendBugEvent({ site: "duckai", operation: "chat", stage: "send", outcome: "failed" }, { root }))
      .rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
    expect(await readFile(victim, "utf8")).toBe("keep")
  })
  // A hardlinked summary is refused on export too, on every
  // platform (atomic replace would not write through it, but its
  // contents are another file's and must not be read as ours).
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    const victim = join(root, "victim-summary.txt")
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(victim, "keep-summary")
    await link(victim, paths.summary)
    expect((await stat(paths.summary)).nlink).toBeGreaterThan(1)
    await expect(exportBugMonitor({ root })).rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
    expect(await readFile(victim, "utf8")).toBe("keep-summary")
  })
  if (canCreateSymlink) await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    const victim = join(root, "victim2.txt")
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(victim, "keep2")
    await symlink(victim, paths.summary)
    await expect(exportBugMonitor({ root })).rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
    expect(await readFile(victim, "utf8")).toBe("keep2")
  })
})

test("site gates: AskAI trial, Infinall Terms/Cloudflare, G4F dialog, T3 picker are exact enums", async () => {
  const cases = [
    ["askai", "askai-trial", "trial-offer"],
    ["infinall", "infinall-terms", "terms-dialog"],
    ["infinall", "infinall-cloudflare", "cloudflare-challenge"],
    ["g4f", "g4f-dialog", "consent-dialog"],
    ["t3-chat", "t3-picker", "picker-options"]
  ]
  for (const [site, gate, gateSignal] of cases) {
    const event = sanitizeBugEvent({ site, operation: "connect", stage: "connect-open",
      outcome: "blocked", error: new Error("BROWSER_CAPTCHA_REQUIRED"),
      retry: { dispatched: false },
      detail: { gate, gateSignal, gateOutcome: "blocked", diagnosis: "challenge" },
      page: { counts: { dialog: 1, toast: 0, modelOptions: 0 } } })
    expect(event.detail).toMatchObject({ gate, gateSignal, gateOutcome: "blocked" })
    expect(event.page.counts.dialog).toBe(1)
    expect(event.retry).toMatchObject({ safety: "manual", dispatched: false, automaticRetry: false })
  }
  const bad = sanitizeBugEvent({ site: "askai", outcome: "blocked",
    detail: { gate: "askai-trial-secret-value", gateSignal: "person@example.com" } })
  expect(bad.detail.gate ?? null).toBeNull()
  expect(JSON.stringify(bad)).not.toContain("person@example.com")
  await withRoot(async (root) => {
    await appendBugEvent({ site: "infinall", operation: "connect", stage: "connect-open",
      outcome: "blocked", error: new Error("BROWSER_ACCESS_DENIED"),
      retry: { dispatched: false },
      detail: { gate: "infinall-cloudflare", gateSignal: "cloudflare-challenge", gateOutcome: "blocked" } }, { root })
    const summary = await bugMonitorSummary({ root })
    expect(summary.byGate["infinall-cloudflare"]).toBe(1)
    expect(summary.latestBySite.infinall).toMatchObject({ gate: "infinall-cloudflare",
      gateSignal: "cloudflare-challenge" })
    expect((await readBugMonitorSummary("infinall", { root })).lastGate).toBe("infinall-cloudflare")
  })
})

test("T3 challenge: busy then HcaptchaRenderTimeoutError/Failed toast, no reply, no resend", () => {
  const event = sanitizeTurnEvent({ site: "t3-chat", step: "challenge-seen",
    outcome: "challenge", busy: true, sawBusy: true, dispatched: true,
    dispatchCount: 1, counts: { ans: 0, busyCount: 1, err: 1 },
    errorClass: "BROWSER_CAPTCHA_REQUIRED", errorName: "HcaptchaRenderTimeoutError",
    diagnosis: "challenge", gate: "t3-challenge",
    gateSignal: "hcaptcha-render-timeout", gateOutcome: "blocked",
    pageCounts: { assistant: 0, busy: 1, toast: 1, dialog: 1 } })
  expect(event.outcome).toBe("blocked")
  expect(event.error).toMatchObject({ code: "BROWSER_CAPTCHA_REQUIRED",
    name: "HcaptchaRenderTimeoutError", class: "human-required" })
  expect(event.detail).toMatchObject({ gate: "t3-challenge",
    gateSignal: "hcaptcha-render-timeout", gateOutcome: "blocked",
    diagnosis: "challenge", busy: true, sawBusy: true })
  expect(event.counts).toMatchObject({ ans: 0, dispatchCount: 1 })
  expect(event.page.counts).toMatchObject({ assistant: 0, toast: 1 })
  // Dispatched + no reply: never resendable, never automatic.
  expect(event.retry).toMatchObject({ safety: "unsafe", dispatched: true, automaticRetry: false })
  const toast = sanitizeTurnEvent({ site: "t3-chat", step: "turn-error",
    outcome: "error", dispatched: true, counts: { ans: 0 },
    errorClass: "BROWSER_CAPTCHA_REQUIRED", gate: "t3-challenge",
    gateSignal: "failed-toast", gateOutcome: "blocked" })
  expect(toast.detail.gateSignal).toBe("failed-toast")
  expect(toast.retry.safety).toBe("unsafe")
})

test("deepseek-login gate derived on connect/discovery login stops only", () => {
  const login = new Error("BROWSER_LOGIN_REQUIRED: sign in")
  for (const operation of ["connect", "discovery"]) {
    const event = sanitizeBugEvent({ site: "deepseek", operation,
      outcome: "blocked", error: login })
    expect(event.detail.gate).toBe("deepseek-login")
    expect(event.detail.gateOutcome).toBe("blocked")
  }
  // Stage-record path (recordBug) derives the same gate.
  for (const step of ["connect-confirm", "cookie-paste", "model-discovery"]) {
    const event = sanitizedBugRecord("deepseek",
      { step, outcome: "blocked", code: "BROWSER_LOGIN_REQUIRED",
        dispatchCount: 0 })
    expect(event.detail.gate, step).toBe("deepseek-login")
    expect(event.detail.gateOutcome, step).toBe("blocked")
  }
  // Never derived for chat, other sites, or other codes; an
  // explicit caller gate always wins.
  expect(sanitizeBugEvent({ site: "deepseek", operation: "chat",
    outcome: "blocked", error: login }).detail.gate).toBeUndefined()
  expect(sanitizeBugEvent({ site: "gemma", operation: "connect",
    outcome: "blocked", error: login }).detail.gate).toBeUndefined()
  expect(sanitizeBugEvent({ site: "deepseek", operation: "connect",
    outcome: "blocked",
    error: new Error("BROWSER_NOT_READY") }).detail.gate).toBeUndefined()
  expect(sanitizeBugEvent({ site: "deepseek", operation: "connect",
    outcome: "blocked", error: login,
    detail: { gate: "google-sign-in" } }).detail.gate)
    .toBe("google-sign-in")
})
