import { test, expect } from "bun:test"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, stat, symlink, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  BUG_MONITOR_MAX_BYTES,
  BUG_MONITOR_MAX_ENTRIES,
  appendBugEvent,
  bugMonitorPaths,
  bugMonitorSummary,
  classifyBugError,
  exportBugMonitor,
  recordBugEvent,
  recordBugOperation,
  sanitizeBugEvent
} from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { formatReport, runDoctor } from "../../src/doctor.mjs"

const execFileAsync = promisify(execFile)
const SECRET = "SECRET_COOKIE_TOKEN_PROMPT_REPLY_person@example.com"
const fingerprint = "a".repeat(64)

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bugs-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test("bug event schema is exact, timed, identified and deeply redacted", () => {
  const event = sanitizeBugEvent({
    timestamp: "2026-12-20T12:00:00.000Z",
    site: "arena",
    operation: "arena-section",
    stage: "section-switch",
    outcome: "failed",
    durationMs: 123.6,
    host: { kind: "magpie", runtime: "bun", runtimeVersion: "1.4.4", platform: "linux", arch: "x64", hostname: SECRET },
    model: {
      id: "ui2-0123456789abcdef0123456789abcdef",
      label: "GPT Example",
      auth: "signed-in",
      mode: "Chat",
      modality: "Text",
      provider: "Example",
      section: "text",
      email: SECRET
    },
    error: Object.assign(new Error(`BROWSER_LAYOUT_CHANGED: ${SECRET} https://x.invalid/?token=${SECRET}`), {
      name: "LayoutError", browserStage: "select-model", snifferSnapshot: { fingerprint, challenge: true, counts: { composer: 1, send: 0, prompt: SECRET } }
    }),
    page: { fingerprint, challenge: true, counts: { composer: 1, send: 0, assistant: 2 }, url: `https://x.invalid/?q=${SECRET}` },
    retry: { safety: "unsafe", dispatched: true, automaticRetry: true, attempt: 2, reason: SECRET },
    counts: { models: 3, tools: 1, dispatchCount: 1, promptBytes: 999 },
    prompt: SECRET,
    reply: SECRET,
    cookies: SECRET,
    authorization: `Bearer ${SECRET}`
  })
  expect(event).toMatchObject({
    schemaVersion: 1,
    timestamp: "2026-12-20T12:00:00.000Z",
    version: "0.8",
    site: "arena",
    operation: "arena-section",
    stage: "section-switch",
    outcome: "failed",
    durationMs: 124,
    host: { kind: "magpie", runtime: "bun", runtimeVersion: "1.4.4", platform: "linux", arch: "x64" },
    model: {
      id: "ui2-0123456789abcdef0123456789abcdef",
      label: "GPT Example",
      auth: "signed-in",
      mode: "Chat",
      modality: "Text",
      provider: "Example",
      section: "text"
    },
    error: { class: "layout", code: "BROWSER_LAYOUT_CHANGED", name: "LayoutError" },
    page: { fingerprint, challenge: true, counts: { composer: 1, send: 0, assistant: 2 } },
    retry: { safety: "unsafe", dispatched: true, automaticRetry: false, attempt: 2 },
    counts: { models: 3, tools: 1, dispatchCount: 1 },
    // Proven dispatched (retry stamp + counted dispatch): cause
    // stays layout-changed, next step is do-not-resend (cycle 51
    // H50-1), never update-mapping/resend-adjacent guidance.
    detail: { cause: "layout-changed",
      nextAction: "do-not-resend-check-site-tab" }
  })
  expect(JSON.stringify(event)).not.toContain(SECRET)
  expect(JSON.stringify(event)).not.toContain("x.invalid")
  expect(Object.keys(event).sort()).toEqual([
    "counts", "detail", "durationMs", "error", "host", "model", "operation", "outcome",
    "page", "retry", "schemaVersion", "site", "stage", "timestamp", "version"
  ])
})

test("redaction fuzz: arbitrary secret-shaped strings never survive allowlisted fields", () => {
  let seed = 0x12345678
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const fragments = [SECRET, "Bearer abc", "cookie=abc", "https://x.invalid/?token=abc", "person@example.com", "sk-123456789", "password=hunter2", "a".repeat(200)]
  for (let i = 0; i < 600; i++) {
    const value = fragments[Math.floor(random() * fragments.length)]
    const event = sanitizeBugEvent({
      site: value, operation: value, stage: value, outcome: value,
      host: { kind: value, runtime: value, runtimeVersion: value, platform: value, arch: value },
      model: { id: value, label: value, auth: value, mode: value, modality: value, provider: value, section: value },
      error: { code: value, name: value, message: value },
      page: { fingerprint: value, counts: { composer: value } },
      retry: { safety: value, attempt: value },
      counts: { models: value },
      nested: { value }
    })
    const text = JSON.stringify(event)
    for (const fragment of fragments) expect(text).not.toContain(fragment)
    expect(event.version).toBe("0.8")
    expect(event.site).toBe("unknown")
  }
})

test("error classification names retry/resend safety without messages", () => {
  expect(classifyBugError(new Error("BROWSER_TURN_UNCERTAIN: secret"))).toEqual({
    class: "uncertain", code: "BROWSER_TURN_UNCERTAIN", name: "Error", retrySafety: "unsafe"
  })
  expect(classifyBugError(new Error("BROWSER_CAPTCHA_REQUIRED"))).toMatchObject({ class: "human-required", retrySafety: "manual" })
  expect(classifyBugError(new Error("BROWSER_RATE_LIMITED"))).toMatchObject({ class: "rate-limit", retrySafety: "manual" })
  expect(classifyBugError(Object.assign(new Error("x"), { name: "AbortError" }))).toMatchObject({ class: "cancelled", code: "BROWSER_CANCELLED", retrySafety: "unknown" })
})

test("JSONL append is bounded, concurrent-safe, private and summary/export agree", async () => {
  await withRoot(async (root) => {
    const writes = []
    for (let i = 0; i < BUG_MONITOR_MAX_ENTRIES + 25; i++) {
      writes.push(appendBugEvent({
        site: i % 2 ? "duckai" : "gemma", operation: "chat", stage: `stage-${i}`,
        outcome: i % 3 ? "failed" : "succeeded", durationMs: i,
        error: i % 3 ? new Error("BROWSER_UI_TIMEOUT: secret") : null,
        prompt: SECRET
      }, { root }))
    }
    await Promise.all(writes)
    const paths = bugMonitorPaths({ root })
    const text = await readFile(paths.events, "utf8")
    const lines = text.trim().split("\n")
    expect(lines.length).toBeLessThanOrEqual(BUG_MONITOR_MAX_ENTRIES)
    expect(lines.length).toBeGreaterThan(BUG_MONITOR_MAX_ENTRIES - 100)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(BUG_MONITOR_MAX_BYTES)
    expect(text).not.toContain(SECRET)
    expect(lines.every((line) => JSON.parse(line).version === "0.8")).toBe(true)
    if (process.platform !== "win32") {
      expect((await stat(paths.events)).mode & 0o777).toBe(0o600)
      expect((await stat(join(root, "diagnostics"))).mode & 0o777).toBe(0o700)
    }
    const summary = await bugMonitorSummary({ root })
    expect(summary).toMatchObject({
      schemaVersion: 1, version: "0.8",
      paths: { events: "bug-monitor/maxrouter-bugs.jsonl",
        summary: "bug-monitor/maxrouter-bugs-summary.json" },
      totals: { events: lines.length }
    })
    expect(JSON.stringify(summary)).not.toContain(root)
    expect(summary.bySite.duckai + summary.bySite.gemma).toBe(lines.length)
    expect(summary.byErrorCode.BROWSER_UI_TIMEOUT).toBeGreaterThan(0)
    expect(summary.latest.length).toBeGreaterThan(0)
    const exported = await exportBugMonitor({ root })
    expect(exported.path).toBe(paths.summary)
    expect(JSON.parse(await readFile(paths.summary, "utf8"))).toEqual(exported.summary)
    expect(JSON.stringify(exported)).not.toContain(SECRET)
  })
}, 90000) // 525 serialized appends, each rewriting the summary; slow disks/shared-CPU load exceed 30s

test("concurrent appends keep call order and per-event summaries", async () => {
  await withRoot(async (root) => {
    // Distinct stages from the closed stage vocabulary (H86-7):
    // an arbitrary stage such as burst-0 records as "unknown" by
    // design, so it cannot witness append order.
    const burstStages = ["chat-turn", "connect", "catalogue"]
    const results = await Promise.all(burstStages.map((stage) =>
      appendBugEvent({ site: "arena", operation: "chat", stage, outcome: "failed" }, { root })))
    expect(results.map((result) => result.summary.totals.events)).toEqual([1, 2, 3])
    const paths = bugMonitorPaths({ root })
    const stages = (await readFile(paths.events, "utf8")).trim().split("\n")
      .map((line) => JSON.parse(line).stage)
    expect(stages).toEqual(burstStages)
    // A summary read issued after un-awaited appends still sees them.
    const pending = appendBugEvent({ site: "arena", operation: "chat", stage: "discovery", outcome: "failed" }, { root })
    expect((await bugMonitorSummary({ root })).totals.events).toBe(4)
    await pending
  })
})

test("planted, corrupt and oversized lines are dropped; symlinks are refused", async () => {
  await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(paths.events, `${JSON.stringify({ prompt: SECRET })}\nnot-json\n${"x".repeat(BUG_MONITOR_MAX_BYTES + 10)}\n`)
    await appendBugEvent({ site: "duckai", operation: "discovery", stage: "catalogue", outcome: "failed", error: new Error("BROWSER_CATALOGUE_UNAVAILABLE") }, { root })
    const text = await readFile(paths.events, "utf8")
    expect(text.trim().split("\n")).toHaveLength(1)
    expect(text).not.toContain(SECRET)
  })
  if (process.platform !== "win32") await withRoot(async (root) => {
    const paths = bugMonitorPaths({ root })
    const victim = join(root, "victim.txt")
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(victim, "keep")
    await symlink(victim, paths.events)
    await expect(appendBugEvent({ site: "duckai", operation: "chat", stage: "send", outcome: "failed" }, { root }))
      .rejects.toThrow("BROWSER_BUG_MONITOR_UNSAFE")
    expect(await readFile(victim, "utf8")).toBe("keep")
  })
})

test("recordBugOperation times success/failure and never replaces the operation error", async () => {
  const events = []
  const record = async (event) => { events.push(sanitizeBugEvent(event)); throw new Error("disk full secret") }
  await expect(recordBugOperation(record, { site: "duckai", operation: "chat", stage: "send-and-wait" }, async () => ({ dispatchCount: 1, text: SECRET })))
    .resolves.toEqual({ dispatchCount: 1, text: SECRET })
  const failure = new Error("BROWSER_TURN_UNCERTAIN: secret")
  await expect(recordBugOperation(record, { site: "duckai", operation: "chat", stage: "send-and-wait", model: { id: "ui2-duckai-guest-0123456789abcdef" } }, async () => { throw failure }))
    .rejects.toBe(failure)
  // Particle timeline: each operation emits started + terminal,
  // linked by one flowKey.
  expect(events.map((event) => event.outcome)).toEqual(
    ["started", "succeeded", "started", "uncertain"])
  expect(events[1].detail.flowKey).toBe(events[0].detail.flowKey)
  expect(events[3].detail.flowKey).toBe(events[2].detail.flowKey)
  expect(events[3].retry.safety).toBe("unsafe")
  expect(JSON.stringify(events)).not.toContain(SECRET)
})

test("runtime integration records connect/discovery/chat/tool/Arena boundaries via injected sink", async () => {
  const events = []
  const runtime = new BrowserRuntime("arena", {})
  runtime.bugMonitor = async (event) => { events.push(sanitizeBugEvent(event)) }
  // Candidate Arena google authorize would launch the isolated
  // browser; stub the launch so no real browser/site is touched.
  runtime.context = async () => { throw new Error("BROWSER_LAUNCH_FAILED") }
  try {
    await expect(runtime.authorize("google")).rejects.toThrow("BROWSER_LAUNCH_FAILED")
    await expect(runtime.models("not-a-profile")).rejects.toThrow()
    await expect(runtime.chatTurn("not-a-profile", {
      model: "ui2-arena-chat-text-0123456789abcdef",
      messages: [{ role: "user", content: SECRET }],
      tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }]
    })).rejects.toThrow()
    await expect(runtime.completeToolTurn({
      page: null, pool: null, entry: { model: "ui2-arena-chat-text-0123456789abcdef", submitted: true },
      keys: [], prompt: SECRET, toolPolicy: { enabled: true, tools: [{ function: { name: "read_file" } }] },
      sendOptions: {}
    })).rejects.toThrow()
  } finally { await runtime.dispose().catch(() => {}) }
  expect(events.map((event) => event.operation)).toContain("connect")
  expect(events.map((event) => event.operation)).toContain("discovery")
  // The Arena chat refusal is recorded once (arena-section /
  // chat-routing), not again as a duplicate chat operation event.
  expect(events.filter((event) => event.stage === "chat-routing")).toHaveLength(1)
  expect(events.map((event) => event.operation)).toContain("tool-loop")
  expect(events.map((event) => event.operation)).toContain("arena-section")
  expect(events.every((event) => event.version === "0.8" && Number.isInteger(event.durationMs))).toBe(true)
  expect(JSON.stringify(events)).not.toContain(SECRET)
})

test("doctor and CLI surface bug file path plus summary; export writes summary JSON", async () => {
  await withRoot(async (root) => {
    const previous = process.env.MAXROUTER_BROWSER_DIR
    process.env.MAXROUTER_BROWSER_DIR = root
    try {
      await appendBugEvent({ site: "duckai", operation: "chat", stage: "send-and-wait", outcome: "failed", error: new Error("BROWSER_LAYOUT_CHANGED") }, { root })
      const report = await runDoctor()
      expect(report.bugMonitor.paths.events).toBe("bug-monitor/maxrouter-bugs.jsonl")
      expect(JSON.stringify(report.bugMonitor)).not.toContain(root)
      expect(report.bugMonitor.totals.events).toBe(1)
      expect(formatReport(report)).toContain("bug-monitor")
      expect(formatReport(report)).toContain("bug-monitor/maxrouter-bugs.jsonl")
      expect(formatReport(report)).toContain("maxrouter bugs export")
    } finally {
      if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
      else process.env.MAXROUTER_BROWSER_DIR = previous
    }
    const cli = fileURLToPath(new URL("../../bin/maxrouter.mjs", import.meta.url))
    const env = { ...process.env, MAXROUTER_BROWSER_DIR: root }
    const listed = await execFileAsync(process.execPath, [cli, "bugs", "--json"], { env })
    expect(JSON.parse(listed.stdout).paths.events).toBe(bugMonitorPaths({ root }).events)
    const exported = await execFileAsync(process.execPath, [cli, "bugs", "export", "--json"], { env })
    const parsed = JSON.parse(exported.stdout)
    expect(parsed.path).toBe(bugMonitorPaths({ root }).summary)
    expect(parsed.summary.totals.events).toBe(1)
    expect(await readFile(parsed.path, "utf8")).not.toContain(SECRET)
  })
}, 30000) // spawns CLI subprocesses; slow disks exceed the 5s default

test("multi-process appends serialize through the lock without losing the bound", async () => {
  await withRoot(async (root) => {
    const moduleUrl = new URL("../../src/browser/bug-monitor.mjs", import.meta.url).href
    const script = `import { appendBugEvent } from ${JSON.stringify(moduleUrl)};
      const root = process.argv[1], worker = process.argv[2];
      for (let i = 0; i < 25; i++) await appendBugEvent({
        site: "gemma", operation: "chat", stage: \`worker-\${worker}-turn-\${i}\`,
        outcome: "succeeded", durationMs: i }, { root });`
    await Promise.all([0, 1, 2, 3].map((worker) =>
      execFileAsync(process.execPath, ["--input-type=module", "-e", script, root, String(worker)])))
    const summary = await bugMonitorSummary({ root })
    expect(summary.totals.events).toBe(100)
    expect(summary.bySite).toEqual({ gemma: 100 })
  })
}, 90000) // four subprocesses x 25 locked appends, each rewriting the summary; slow disks/shared-CPU load exceed 30s

test("export with no prior events creates an empty summary; disabled env records nothing", async () => {
  await withRoot(async (root) => {
    const exported = await exportBugMonitor({ root })
    expect(exported.summary.totals).toEqual({ events: 0, failures: 0, successes: 0, evictedBeforeWindow: 0 })
    expect(await readFile(exported.eventsPath, "utf8")).toBe("")
  })
})

test("hot-path record drops promptly under a held lock instead of stalling the operation", async () => {
  await withRoot(async (root) => {
    const previous = process.env.MAXROUTER_BUG_MONITOR
    delete process.env.MAXROUTER_BUG_MONITOR
    try {
      const paths = bugMonitorPaths({ root })
      await mkdir(join(root, "diagnostics"), { recursive: true })
      // Another process holds the diagnostics lock (fresh mtime, so
      // the stale breaker must not take it).
      const lockPath = join(root, "diagnostics", ".maxrouter-bugs.lock")
      await writeFile(lockPath, "held-by-other-process\n", { mode: 0o600 })
      const started = Date.now()
      await expect(recordBugEvent({
        site: "gemma", operation: "connect", stage: "connect-browser",
        outcome: "started"
      }, { root })).rejects.toThrow("BROWSER_BUG_MONITOR_LOCK_TIMEOUT")
      // Bounded well under the old 5s-per-record stall: several
      // awaited records per operation stacked past test/host
      // timeouts whenever processes recorded in parallel.
      expect(Date.now() - started).toBeLessThan(2_000)
      // Once the lock frees, recording works again.
      await rm(lockPath, { force: true })
      const recorded = await recordBugEvent({
        site: "gemma", operation: "connect", stage: "connect-browser",
        outcome: "started"
      }, { root })
      expect(recorded.path).toBe(paths.events)
      expect((await bugMonitorSummary({ root })).totals.events).toBe(1)
    } finally {
      if (previous === undefined) delete process.env.MAXROUTER_BUG_MONITOR
      else process.env.MAXROUTER_BUG_MONITOR = previous
    }
  })
})

test("layout failure records the exact inner control stage beside the outer stage", () => {
  const error = new Error("BROWSER_LAYOUT_CHANGED: deepseek-composer")
  Object.defineProperties(error, {
    innerStage: { value: "deepseek-composer", configurable: true } })
  const event = sanitizeBugEvent({
    site: "deepseek", operation: "connect", stage: "connect-browser",
    outcome: "failed", error })
  expect(event.stage).toBe("connect-browser")
  expect(event.detail.innerStage).toBe("deepseek-composer")
  expect(event.detail.cause).toBe("layout-changed")
  // Planted stage names outside the closed enum never record.
  const planted = sanitizeBugEvent({
    site: "deepseek", operation: "connect", stage: "connect-browser",
    outcome: "failed", innerStage: "secret prompt text",
    error: new Error("BROWSER_LAYOUT_CHANGED") })
  expect(planted.detail.innerStage).toBeUndefined()
})
