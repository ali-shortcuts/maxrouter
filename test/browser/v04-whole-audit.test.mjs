// Whole-project v0.4 audit regressions (HEAD 3951c24): reachable
// error paths across hosts/sites/accounts/cookies/existing-browser
// that collapsed, silently substituted another mode, or dropped
// request parts instead of failing closed precisely.
import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import {
  ExistingBrowserRuntime, existingBrowserPaths,
  EXISTING_BROWSER_PROFILE_ID
} from "../../src/browser/existing-browser.mjs"
import { createSiteCookieImporter } from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { runConnection } from "../../src/browser/connection-command.mjs"
import {
  addAccount, createAccountRegistry, mergeLegacyConnections
} from "../../src/browser/accounts.mjs"
import { failureDescriptor } from "../../integrations/deepseek-harness/bridge.ts"
import { setupExistingBrowser } from "../../src/browser/existing-browser-setup.mjs"
import { runDoctor } from "../../src/doctor.mjs"
import { DuckAIPlugin } from "../../index.mjs"
import { readdir, stat } from "node:fs/promises"

async function withConfig(sites, fn) {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-audit-"))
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

describe("existing-browser mode is honored on every host surface", () => {
  test("harness (MCP/DSH) routes to the existing tab, never isolated login/mapping", async () => {
    await withConfig({ arena: { existingBrowser: true } }, async () => {
      const harness = new BrowserHarness({ connections: {} })
      const site = harness.listSites().find((s) => s.id === "arena")
      expect(site.mappingReady).toBe(true)
      expect(site.connectionConfigured).toBe(true)
      // No token/setup in the temp config: the precise existing-browser
      // setup error proves the route; isolated mode would say
      // BROWSER_LOGIN_REQUIRED / BROWSER_MAPPING_REQUIRED instead.
      await expect(harness.models({ site: "arena" }))
        .rejects.toThrow(/EXISTING_BROWSER_(NOT_SET_UP|NOT_CONNECTED)/)
      await harness.dispose()
    })
  })
  test("harness unsupported site fails closed with its precise code", async () => {
    await withConfig({ g4f: { existingBrowser: true } }, async () => {
      const harness = new BrowserHarness({ connections: {} })
      await expect(harness.models({ site: "g4f" }))
        .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
      await expect(harness.chat({ site: "g4f", model: "ui2-x",
        conversationId: "conv-1", agent: "a",
        messages: [{ role: "user", content: "hi" }] }))
        .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
      await harness.dispose()
    })
  })
  test("harness explicit account selector refuses existing-browser instead of using the account profile", async () => {
    await withConfig({ gemma: { existingBrowser: true } }, async () => {
      const profile = randomUUID()
      const { registry } = mergeLegacyConnections(
        createAccountRegistry(), { gemma: profile }, { now: 1 })
      let factoryCalls = 0
      const harness = new BrowserHarness({
        connections: { gemma: profile }, accountRegistry: registry,
        accountConnected: () => true,
        runtimeFactory: () => { factoryCalls++; throw new Error("must not run") }
      })
      // Registry presence alone is the production MCP/DSH shape and
      // must not block the unscoped existing-browser entry; only an
      // explicit account selector refuses.
      const accountId = registry.sites.gemma.accounts[0].id
      await expect(harness.models({ site: "gemma", account: accountId }))
        .rejects.toThrow("EXISTING_BROWSER_ACCOUNT_UNSUPPORTED")
      expect(factoryCalls).toBe(0)
      await harness.dispose()
    })
  })
  test("CLI connect refuses cookie/google/isolated substitution in existing-browser mode", async () => {
    await withConfig({ gemma: { existingBrowser: true } }, async () => {
      for (const mode of ["browser", "google", "cookies"]) {
        const errors = []
        let factoryCalls = 0
        const code = await runConnection("gemma", mode, {
          runtimeFactory: () => { factoryCalls++; throw new Error("must not run") },
          log: () => {}, reportError: (t) => errors.push(t)
        })
        expect(code).toBe(1)
        expect(factoryCalls).toBe(0)
        expect(errors.join(" ")).toContain(
          mode === "cookies"
            ? "EXISTING_BROWSER_COOKIE_PASTE_NOT_USED"
            : "EXISTING_BROWSER_")
      }
    })
  })
})

describe("existing-browser paths and chat contract", () => {
  test("relative env dirs are refused and legacy env names are honored", () => {
    expect(() => existingBrowserPaths({
      home: "/home/example", platform: "linux",
      env: { MAXROUTER_CONFIG_DIR: "relative/config" }
    })).toThrow("INVALID_BROWSER_ENV_PATH")
    expect(() => existingBrowserPaths({
      home: "/home/example", platform: "linux",
      env: { MAXROUTER_BROWSER_DIR: "relative/browser" }
    })).toThrow("INVALID_BROWSER_ENV_PATH")
    const legacy = existingBrowserPaths({
      home: "/home/example", platform: "linux",
      env: { MAXROUTER_CONFIG_DIR: "/tmp/legacy-config",
        MAXROUTER_BROWSER_DIR: "/tmp/legacy-browser" }
    })
    expect(legacy.configDir).toBe("/tmp/legacy-config")
    expect(legacy.dataDir).toBe("/tmp/legacy-browser")
  })
  test("tools/metadata are refused, never silently dropped; a second conversation cannot mix into the one tab", async () => {
    const commands = []
    const sender = async (command) => {
      commands.push(command.type)
      if (command.type === "discover-models")
        return { requestId: command.requestId, ok: true,
          models: [{ label: "Model X", value: "model-x" }],
          dispatched: false }
      return { requestId: command.requestId, ok: true,
        text: "OK", dispatched: true }
    }
    const runtime = new ExistingBrowserRuntime("gemma",
      { existingBrowser: true }, sender)
    const body = (extra = {}) => ({ model: "model-x",
      messages: [{ role: "user", content: "hi" }], ...extra })
    await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
      body({ tools: [{ type: "function",
        function: { name: "read", parameters: {} } }] }),
      undefined, { key: "conv-1", agent: "a" }))
      .rejects.toThrow(/BROWSER_TOOL|BROWSER_UNSUPPORTED/)
    await expect(runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
      body({ metadata: { arenaSection: "code" } }),
      undefined, { key: "conv-1", agent: "a" }))
      .rejects.toThrow("BROWSER_UNSUPPORTED_PARAMETER")
    expect(commands).toEqual([])
    const first = await runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
      body(), undefined, { key: "conv-1", agent: "a" })
    expect(first.text).toBe("OK")
    // A second conversation cannot mix into the one tab: it rolls
    // the tab onto a fresh thread and dispatches live instead of
    // conflicting with the stale lock (lane 3).
    const second = await runtime.chatTurn(EXISTING_BROWSER_PROFILE_ID,
      body(), undefined, { key: "conv-2", agent: "b" })
    expect(second.text).toBe("OK")
    expect(second.cached).toBe(false)
    await runtime.dispose()
  })
})

describe("cookie import and DSH error surfacing", () => {
  test("a failed clear of the old session refuses before adding the new one (no hybrid identity)", async () => {
    const calls = []
    const importer = createSiteCookieImporter({
      clearCookies: async () => { calls.push("clear"); throw new Error("private") },
      addCookies: async () => { calls.push("add") }
    }, { goto: async () => { calls.push("goto"); return { status: () => 200 } } },
    siteById("duckai"))
    await expect(importer("session=fixture-only"))
      .rejects.toThrow("COOKIE_IMPORT_RESTART_REQUIRED")
    expect(calls).toEqual(["clear"])
  })
  test("DSH surfaces precise network/existing/terms/env codes instead of collapsing", () => {
    for (const code of [
      "BROWSER_NETWORK_PROXY_TUNNEL_FAILED",
      "BROWSER_NETWORK_TLS_CERTIFICATE_FAILED",
      "BROWSER_NETWORK_DNS_FAILED",
      "EXISTING_BROWSER_NOT_SET_UP",
      "EXISTING_BROWSER_SITE_UNSUPPORTED",
      "EXISTING_BROWSER_ACCOUNT_UNSUPPORTED",
      "ARENA_TERMS_HUMAN_CHOICE_REQUIRED",
      "BROWSER_ARENA_TERMS_REQUIRED",
      "BROWSER_CONNECTIONS_UNTRUSTED",
      "INVALID_BROWSER_ENV_PATH",
      "ONE_BROWSER_TAB_BUDGET"
    ]) {
      const described = failureDescriptor(new Error(`${code}: private detail`))
      expect(described.code).toBe(`MAXROUTER_${code}`)
      expect(described.message).not.toContain("private detail")
    }
  })
  test("extension manifest version matches the two-number product version", async () => {
    const pkg = JSON.parse(await readFile(
      new URL("../../package.json", import.meta.url), "utf8"))
    const display = pkg.version.split(".").slice(0, 2).join(".")
    for (const path of ["../../extension/manifest.json"]) {
      const manifest = JSON.parse(await readFile(
        new URL(path, import.meta.url), "utf8"))
      expect(manifest.version).toBe(display)
    }
  })
})

describe("existing-browser setup and doctor", () => {
  test("invalid setup input writes nothing; valid setup is owner-only and idempotent", async () => {
    await withConfig({}, async (dir) => {
      // Setup refuses a config pin that is a parent of home
      // (H49-2/H81-3), so the fixture home is a sibling root,
      // never inside the config dir.
      const home = await mkdtemp(join(tmpdir(), "maxrouter-audit-home-"))
      await expect(setupExistingBrowser({
        extensionId: "not-an-id", browser: "chrome",
        env: { ...process.env }, home, platform: process.platform,
        execPath: process.execPath, packageRoot: process.cwd()
      })).rejects.toThrow("EXISTING_BROWSER_EXTENSION_ID_INVALID")
      expect(await readdir(dir)).toEqual(["browser.json"])
      const first = await setupExistingBrowser({
        extensionId: "ibpmmkagcnggbcpcfpabebjlmcnlfebj", browser: "chrome",
        env: { ...process.env }, home, platform: process.platform,
        execPath: process.execPath, packageRoot: process.cwd()
      })
      if (process.platform === "win32") {
        expect(first.installedManifest).toBeNull()
        expect(first.registryFile).toContain(".reg")
      } else expect(first.installedManifest).toContain("NativeMessagingHosts")
      if (process.platform !== "win32") {
        const tokenMode = (await stat(join(dir, "existing-browser.token"))).mode & 0o777
        expect(tokenMode).toBe(0o600)
      }
      const token = await readFile(join(dir, "existing-browser.token"), "utf8")
      await setupExistingBrowser({
        extensionId: "ibpmmkagcnggbcpcfpabebjlmcnlfebj", browser: "edge",
        env: { ...process.env }, home, platform: process.platform,
        execPath: process.execPath, packageRoot: process.cwd()
      })
      expect(await readFile(join(dir, "existing-browser.token"), "utf8"))
        .toBe(token)
      await rm(home, { recursive: true, force: true })
    })
  })
  test("doctor reports existing-browser sites honestly, no cookie auth mode", async () => {
    await withConfig({
      arena: { existingBrowser: true },
      g4f: { existingBrowser: true }
    }, async () => {
      const report = await runDoctor()
      const arena = report.sites.find((s) => s.id === "arena")
      const g4f = report.sites.find((s) => s.id === "g4f")
      expect(arena.existingBrowser).toBe(true)
      expect(arena.mappingReady).toBe(true)
      expect(arena.authModes).toEqual(["existing-browser"])
      expect(g4f.mappingReady).toBe(false)
      expect(g4f.mapping.error).toBe("EXISTING_BROWSER_SITE_UNSUPPORTED")
    })
  })
})

describe("provider auth actions", () => {
  test("unknown action and null payload are coded refusals, not crashes or login masking", async () => {
    const hooks = await DuckAIPlugin({}, { existingBrowser: true,
      existingBrowserSender: async () => { throw new Error("must not run") } })
    expect(await hooks.auth.action("bogus", async () => null, {}))
      .toMatchObject({ ok: false, message: "BROWSER_REQUEST_INVALID" })
    expect(await hooks.auth.action("close-conversation",
      async () => null, null))
      .toMatchObject({ ok: false, message: "BROWSER_REQUEST_INVALID" })
    await hooks.dispose()
  })
})
