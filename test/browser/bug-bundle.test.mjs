import { test, expect } from "bun:test"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  BUG_BUNDLE_FILENAME,
  BUG_BUNDLE_SCHEMA,
  bugBundleGuidance,
  collectBugBundle,
  parseBugBundleArgs,
  writeBugBundle
} from "../../src/browser/bug-bundle.mjs"
import { appendBugEvent, bugMonitorPaths } from "../../src/browser/bug-monitor.mjs"
import { appendDiagnosticsLog, diagnosticsLogPath } from "../../src/browser/diagnostics.mjs"

const execFileAsync = promisify(execFile)
const SECRET = "SECRET_COOKIE_TOKEN_PROMPT_REPLY_person@example.com"
const cliPath = fileURLToPath(new URL("../../bin/maxrouter.mjs", import.meta.url))

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-bundle-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}

const fakeDoctor = async () => ({
  ok: false,
  version: "0.4",
  transport: "browser-ui-only",
  checks: [
    { id: "config", ok: true },
    { id: "duckai", ok: false, detail: `leak ${SECRET} /home/someone/browser.json` }
  ],
  sites: [{
    id: "duckai",
    url: "https://duck.ai/",
    optionsValid: true,
    mappingReady: true,
    existingBrowser: false,
    authModes: ["guest", SECRET],
    guestEligible: true,
    manualGoogleStatus: "not-offered",
    liveChatVerified: false,
    channel: null,
    executableFound: null,
    mapping: { chatReady: true, pickerReady: true, missing: [], error: null, selectors: SECRET },
    browser: { browserClass: "chrome", effectiveChannel: "chrome",
      configuredChannel: null, bundledChromium: false, channelOverridden: false,
      executablePath: `/home/someone/${SECRET}` },
    readiness: { label: SECRET, state: "unknown" },
    bugMonitor: { file: "maxrouter-bugs.jsonl", eventCount: 1, lastCode: "BROWSER_LAYOUT_CHANGED" }
  }],
  bugMonitor: { paths: { events: `/home/someone/${SECRET}` } }
})

test("parseBugBundleArgs accepts only bundle [--json] [--out <path>]", () => {
  expect(parseBugBundleArgs(["bundle"])).toEqual({ json: false, out: null })
  expect(parseBugBundleArgs(["bundle", "--json"])).toEqual({ json: true, out: null })
  expect(parseBugBundleArgs(["bundle", "--out", "C:\\Users\\x\\bundle.json"]))
    .toEqual({ json: false, out: "C:\\Users\\x\\bundle.json" })
  expect(parseBugBundleArgs(["bundle", "--out"])).toBeNull()
  expect(parseBugBundleArgs(["bundle", "--out", "a", "--out", "b"])).toBeNull()
  expect(parseBugBundleArgs(["bundle", "--json", "--json"])).toBeNull()
  expect(parseBugBundleArgs(["bundle", "--site", "duckai"])).toBeNull()
  expect(parseBugBundleArgs(["export"])).toBeNull()
  expect(parseBugBundleArgs([])).toBeNull()
})

test("collectBugBundle is allowlist-only: no secrets, paths, labels or message text", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({
      site: "duckai", operation: "chat", stage: "chat-turn", outcome: "failed",
      durationMs: 12,
      error: Object.assign(new Error(`BROWSER_LAYOUT_CHANGED: ${SECRET}`),
        { code: "BROWSER_LAYOUT_CHANGED" }),
      prompt: SECRET, cookies: SECRET
    }, { root })
    await appendDiagnosticsLog("duckai", {
      stage: "send-and-wait", code: "BROWSER_LAYOUT_CHANGED",
      viewport: { width: 1280, height: 585 },
      counts: { composer: 1, send: 0, prompt: 9 },
      challenge: false,
      composer: { tag: "textarea", name: SECRET, placeholderPresent: true, editable: true },
      buttons: [{ role: "button", label: SECRET, type: "button", testid: SECRET,
        disabled: false, w: 40, h: 40, pos: "right" }],
      bug: { step: "send-and-wait", model: SECRET, errorClass: "layout" },
      prompt: SECRET
    }, { root })
    // A planted diagnostics line for another site must be dropped,
    // never carried into the shareable bundle.
    await mkdir(join(root, "diagnostics"), { recursive: true })
    await writeFile(diagnosticsLogPath("gemma", { root }),
      `${JSON.stringify({ at: new Date().toISOString(), site: "gemma",
        stage: "send-and-wait", code: "BROWSER_LAYOUT_CHANGED",
        prompt: SECRET, cookies: SECRET })}\nnot json ${SECRET}\n`, { mode: 0o600 })

    const bundle = await collectBugBundle({ root, doctor: fakeDoctor })
    const text = JSON.stringify(bundle)
    expect(bundle.schema).toBe(BUG_BUNDLE_SCHEMA)
    expect(bundle.sendThisFile).toBe(BUG_BUNDLE_FILENAME)
    expect(bundle.maxrouter.version).toMatch(/^\d+\.\d+$/)
    expect(bundle.maxrouter.commit === null
      || /^[0-9a-f]{40}$/.test(bundle.maxrouter.commit)).toBe(true)
    expect(bundle.monitor.files).toEqual({
      events: "maxrouter-bugs.jsonl",
      summary: "maxrouter-bugs-summary.json",
      bundle: BUG_BUNDLE_FILENAME
    })
    expect(bundle.monitor.summary.totals.events).toBe(1)
    expect(bundle.monitor.events).toHaveLength(1)
    expect(bundle.monitor.events[0].error.code).toBe("BROWSER_LAYOUT_CHANGED")
    expect(bundle.diagnostics.sites.duckai.entries).toHaveLength(1)
    expect(bundle.diagnostics.sites.duckai.entries[0].counts)
      .toEqual({ composer: 1, send: 0 })
    expect(bundle.diagnostics.sites.duckai.entries[0].buttons[0])
      .not.toHaveProperty("label")
    expect(bundle.diagnostics.sites.gemma.entries).toHaveLength(1)
    expect(bundle.diagnostics.sites.gemma.droppedLines).toBe(1)
    expect(bundle.siteStatus).toHaveLength(1)
    expect(bundle.siteStatus[0]).toMatchObject({
      id: "duckai", mappingReady: true, liveChatVerified: false,
      authModes: ["guest"]
    })
    expect(bundle.doctor.checks).toEqual([
      { id: "config", ok: true, warning: false },
      { id: "duckai", ok: false, warning: false }
    ])
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain(root)
    expect(text).not.toContain("/home/")
    expect(text).not.toContain("person@example.com")
  })
})

test("writeBugBundle writes one private bundle file and refuses a symlinked target", async () => {
  await withRoot(async (root) => {
    const result = await writeBugBundle({ root, doctor: fakeDoctor })
    expect(result.path).toBe(join(root, "diagnostics", BUG_BUNDLE_FILENAME))
    expect(result.bundle.monitor.summary.totals.events).toBe(0)
    const written = JSON.parse(await readFile(result.path, "utf8"))
    expect(written.schema).toBe(BUG_BUNDLE_SCHEMA)
    if (process.platform !== "win32")
      expect((await stat(result.path)).mode & 0o777).toBe(0o600)

    const victim = join(root, "victim.json")
    await writeFile(victim, "keep me")
    const link = join(root, "link.json")
    await symlink(victim, link)
    await expect(writeBugBundle({ root, doctor: fakeDoctor, out: link }))
      .rejects.toThrow(/BROWSER_BUG_MONITOR_UNSAFE/)
    expect(await readFile(victim, "utf8")).toBe("keep me")

    const chosen = join(root, "chosen-bundle.json")
    const second = await writeBugBundle({ root, doctor: fakeDoctor, out: chosen })
    expect(second.path).toBe(chosen)
    expect(JSON.parse(await readFile(chosen, "utf8")).sendThisFile)
      .toBe(BUG_BUNDLE_FILENAME)
  })
})

test("guidance names exactly one file to send, plain English", () => {
  const guidance = bugBundleGuidance("/some/dir/maxrouter-bug-bundle.json")
  expect(guidance).toContain("/some/dir/maxrouter-bug-bundle.json")
  expect(guidance).toContain("Send only this one file")
  expect(guidance).toContain("Do not send cookies, passwords, tokens")
  expect(guidance).not.toMatch(/[\u0600-\u06ff]/u)
})

test("CLI: bugs bundle writes the file and prints the next step", async () => {
  await withRoot(async (root) => {
    await appendBugEvent({
      site: "gemma", operation: "discovery", stage: "model-discovery",
      outcome: "succeeded", durationMs: 3
    }, { root })
    const env = { ...process.env, MAXROUTER_BROWSER_DIR: root,
      MAXROUTER_CONFIG_DIR: join(root, "config") }
    // 4f8e8d15 (sprint86 H74-10): a doctor failure (or recording
    // off) inside the bundle is surfaced with a WARN and exit 1,
    // never hidden behind a clean "bundle written" exit 0. The
    // bundle file is still written either way; the exit code must
    // agree exactly with the warnings printed.
    const runBundle = async (args) => {
      try {
        const { stdout } = await execFileAsync(process.execPath,
          [cliPath, "bugs", "bundle", ...args], { env })
        return { stdout, code: 0 }
      } catch (error) {
        if (typeof error.stdout !== "string") throw error
        return { stdout: error.stdout, code: error.code }
      }
    }
    const first = await runBundle([])
    const { stdout } = first
    expect([0, 1]).toContain(first.code)
    expect(stdout.includes("WARN ")).toBe(first.code === 1)
    const bundlePath = join(root, "diagnostics", BUG_BUNDLE_FILENAME)
    expect(stdout).toContain(bundlePath)
    expect(stdout).toContain("Send only this one file")
    expect(stdout).not.toMatch(/[\u0600-\u06ff]/u)
    const bundle = JSON.parse(await readFile(bundlePath, "utf8"))
    expect(bundle.monitor.summary.totals.events).toBe(1)
    expect(bundle.siteStatus.map((site) => site.id)).toEqual([
      "duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena", "deepseek"
    ])
    expect(JSON.stringify(bundle)).not.toContain(root)

    const jsonRun = await runBundle(["--json"])
    const parsed = JSON.parse(jsonRun.stdout)
    expect(parsed).toMatchObject({ path: bundlePath, sendThisFile: BUG_BUNDLE_FILENAME })
    expect(parsed.totals.events).toBe(1)
    // H74-10: exit code, warnings, doctorOk and recordingEnabled
    // tell one consistent story.
    expect(Array.isArray(parsed.warnings)).toBe(true)
    expect(jsonRun.code).toBe(parsed.warnings.length ? 1 : 0)
    expect(parsed.warnings.length === 0)
      .toBe(parsed.doctorOk === true && parsed.recordingEnabled === true)

    await expect(execFileAsync(process.execPath,
      [cliPath, "bugs", "bundle", "--site", "duckai"], { env }))
      .rejects.toMatchObject({ code: 1 })
    // The canonical monitor files keep their established names.
    expect(bugMonitorPaths({ root }).events.endsWith("maxrouter-bugs.jsonl")).toBe(true)
  })
}, 30000) // three real CLI processes; slow Windows disks exceed the 5s default
