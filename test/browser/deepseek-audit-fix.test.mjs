// DeepSeek connect-path audit regressions: existing-browser wiring
// in the production (registry-backed) harness, parent-domain cookie
// scope, monitor ground truth, and mapping-report honesty.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { ExistingBrowserRuntime } from "../../src/browser/existing-browser.mjs"
import { createAccountRegistry } from "../../src/browser/accounts.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById, selectorMap, mappingReport } from "../../src/browser/sites.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { deepSeekCatalogueRows } from "../../src/browser/deepseek-driver.mjs"

async function withConfig(sites, fn) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-ds-audit-"))
  const prev = process.env.MAXROUTER_CONFIG_DIR
  const prevBrowser = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_CONFIG_DIR = dir
  process.env.MAXROUTER_BROWSER_DIR = join(dir, "browser")
  await writeFile(join(dir, "browser.json"),
    JSON.stringify({ sites }), { mode: 0o600 })
  try { return await fn(dir) } finally {
    if (prev === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = prev
    if (prevBrowser === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = prevBrowser
    await rm(dir, { recursive: true, force: true })
  }
}

describe("deepseek existing-browser in production harness shape", () => {
  test("registry presence alone does not block discovery/chat/status; explicit account does", async () => {
    await withConfig({ deepseek: { existingBrowser: true } }, async () => {
      const sender = async (command) => command.type === "discover-models"
        ? { ok: true, siteId: "deepseek", dispatched: false,
            models: [{ label: "DeepSeek Chat (Search on)",
              value: "deepseek-chat:search-on+deepthink-off" }] }
        : { ok: true, siteId: "deepseek", dispatched: true, text: "hi" }
      const harness = new BrowserHarness({
        connections: {}, accountRegistry: createAccountRegistry(),
        runtimeFactory: (site) =>
          new ExistingBrowserRuntime(site, { existingBrowser: true }, sender)
      })
      const listed = harness.listSites().find((s) => s.id === "deepseek")
      expect(listed.mappingReady).toBe(true)
      expect(listed.connectionConfigured).toBe(true)
      const models = await harness.models({ site: "deepseek" })
      expect(models.models).toHaveLength(1)
      expect(models.models[0].tool_call).toBe(false)
      const chat = await harness.chat({ site: "deepseek",
        model: models.models[0].id, conversationId: "conv-1", agent: "a",
        messages: [{ role: "user", content: "hi" }] })
      expect(chat.text).toBe("hi")
      const status = await harness.status({ site: "deepseek" })
      expect(status.mappingReady).toBe(true)
      expect(status.existingBrowser).toBe(true)
      await expect(harness.models({ site: "deepseek", account: randomUUID() }))
        .rejects.toThrow("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED")
      await harness.dispose()
    })
  })
})

describe("deepseek cookie parent-domain scope", () => {
  test("bare parent domain without hostOnly is a domain cookie; explicit hostOnly honored", () => {
    const site = siteById("deepseek")
    const bare = parseSiteCookies(JSON.stringify([
      { name: "sess", value: "abc", domain: "deepseek.com", path: "/" }]), site)
    expect(bare[0].domain).toBe(".deepseek.com")
    // Explicit hostOnly beside a bare domain stays exact; beside a
    // leading-dot domain it is a scope contradiction (H20-12).
    const explicit = parseSiteCookies(JSON.stringify([
      { name: "sess", value: "abc", domain: "deepseek.com", path: "/",
        hostOnly: true }]), site)
    expect(explicit[0].url).toBe("https://deepseek.com/")
  })
})

describe("deepseek monitor ground truth", () => {
  test("cookie-paste login stop diagnoses session-not-accepted", () => {
    const event = sanitizeBugEvent({ site: "deepseek", operation: "connect",
      stage: "cookie-paste", outcome: "blocked",
      error: new Error("BROWSER_LOGIN_REQUIRED"),
      detail: { authPath: "cookie-paste" }, retry: { dispatched: false } })
    expect(event.detail.gate).toBe("deepseek-login")
    expect(event.detail.diagnosis).toBe("session-not-accepted")
  })
  test("deepseek-chat/ provider prefix resolves the mode label", async () => {
    await withConfig({}, async () => {
      const runtime = new BrowserRuntime("deepseek", {})
      const rows = deepSeekCatalogueRows()
      const row = [...rows.values()][0]
      const profile = randomUUID()
      runtime.cacheCatalogue(profile, rows)
      expect(runtime.bugModel(`deepseek-chat/${row.id}`, profile).label)
        .toBe(row.name)
      await runtime.dispose()
    })
  })
})

describe("deepseek mapping report honesty", () => {
  test("complete custom CSS map never claims chat/picker ready", () => {
    const site = siteById("deepseek")
    // Distinct reviewed elements per control: one selector for two
    // controls is rejected (cycle 53 duplicate gate, 18257027).
    const custom = { composer: "textarea", send: "button.send",
      newChat: "button.new-chat", assistant: ".a", busy: ".b", modelSelect: "select" }
    const report = mappingReport(site, selectorMap(site, custom))
    expect(report.chatReady).toBe(false)
    expect(report.pickerReady).toBe(false)
    expect(report.missing).toEqual(["deepseek-structural-driver"])
    expect(mappingReport(site, selectorMap(site, {})).chatReady).toBe(true)
  })
})
