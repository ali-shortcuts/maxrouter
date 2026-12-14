import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runDoctor, formatReport } from "../src/doctor.mjs"
import { readBrowserConfig, optionsForSite } from "../src/browser/config.mjs"

test("offline doctor reports unmapped sites honestly and never claims live success", async () => {
  const old = process.env.MULTIVERSE_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MULTIVERSE_CONFIG_DIR = dir
  try {
    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(report.sites).toHaveLength(7)
    expect(report.sites.every((site) => site.liveChatVerified === false)).toBe(true)
    expect(report.sites.every((site) => JSON.stringify(site.authModes) === JSON.stringify(["browser-or-guest", "paste-own-site-cookies"]))).toBe(true)
    expect(report.sites.find((site) => site.id === "duckai").manualGoogleStatus).toBe("not-offered")
    expect(report.sites.find((site) => site.id === "infinall").manualGoogleStatus).toBe("not-observed")
    expect(report.sites.find((site) => site.id === "g4f").mappingReady).toBe(false)
    expect(report.sites.find((site) => site.id === "gemma").mappingReady).toBe(true)
    expect(report.sites.filter((site) => site.mappingReady)).toHaveLength(2)
    expect(report.sites.find((site) => site.id === "duckai").mappingReady).toBe(true)
    expect(formatReport(report)).toContain("setup required")
    expect(JSON.stringify(report)).not.toContain("access_token")
  } finally {
    if (old === undefined) delete process.env.MULTIVERSE_CONFIG_DIR; else process.env.MULTIVERSE_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})
test("configuration rejects old APIs and unknown providers instead of silently enabling them", async () => {
  const old = process.env.MULTIVERSE_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MULTIVERSE_CONFIG_DIR = dir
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
    if (old === undefined) delete process.env.MULTIVERSE_CONFIG_DIR; else process.env.MULTIVERSE_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})

test("malformed saved selectors and malformed override records never silently use site defaults", async () => {
  const previous = process.env.MULTIVERSE_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-strict-config-"))
  process.env.MULTIVERSE_CONFIG_DIR = root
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
    if (previous === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    else process.env.MULTIVERSE_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("doctor marks null site options invalid without echoing malformed option values", async () => {
  const previous = process.env.MULTIVERSE_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-doctor-invalid-"))
  process.env.MULTIVERSE_CONFIG_DIR = root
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
    if (previous === undefined) delete process.env.MULTIVERSE_CONFIG_DIR
    else process.env.MULTIVERSE_CONFIG_DIR = previous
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
  const old = process.env.MULTIVERSE_CONFIG_DIR
  const dir = await mkdtemp(join(tmpdir(), "browser-config-"))
  process.env.MULTIVERSE_CONFIG_DIR = dir
  try {
    await writeFile(join(dir, "browser.json"), JSON.stringify({ sites: { removedsite: {}, duckai: { channel: "chrome" } } }))
    expect(optionsForSite("duckai").channel).toBe("chrome")
    const report = await runDoctor()
    expect(report.ok).toBe(false)
    expect(report.checks[0].detail).toContain("UNKNOWN_SITE")
  } finally {
    if (old === undefined) delete process.env.MULTIVERSE_CONFIG_DIR; else process.env.MULTIVERSE_CONFIG_DIR = old
    await rm(dir, { recursive: true, force: true })
  }
})
