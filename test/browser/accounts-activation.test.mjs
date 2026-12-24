// Accounts 2-5 activation: bound authorize (both host methods),
// CLI accounts management + connect --account, MCP maxrouter_accounts
// management, and reload visibility on OpenCode 2.x / harness (DSH
// shares the harness). Fixture runtimes only: no live website, no
// sign-in, no cookie value leaves the fixture.
import { test, expect, afterAll } from "bun:test"
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { BrowserRuntime, profileOf } from "../../src/browser/runtime.mjs"
import { defineBrowserProvider } from "../../src/browser/provider.mjs"
import {
  AccountRegistryStore, createAccountRegistry, mergeLegacyConnections,
  addAccount, listAccounts
} from "../../src/browser/accounts.mjs"
import { AccountManagement } from "../../src/browser/account-management.mjs"
import { runAccountsCli } from "../../src/browser/accounts-cli.mjs"
import { connectionArgs, runConnection } from "../../src/browser/connection-command.mjs"
import { BrowserHarness, createAccountBrowserHarness } from "../../src/browser/harness.mjs"
import { createMcpServer, MCP_TOOLS } from "../../src/browser/mcp.mjs"
import { accountSitePlugins, accountSlotPlugin } from "../../index.mjs"
import * as v1Face from "../../opencode.mjs"
import { setup } from "../../opencode2.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

const NOW = 1_700_000_000_000
async function tmpRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-acct-activation-"))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}
// Registry with gemma slot1 (migrated) + slot2 "Work".
function fixtureRegistry() {
  const profile1 = randomUUID(), profile2 = randomUUID()
  let { registry } = mergeLegacyConnections(createAccountRegistry(),
    { gemma: profile1 }, { now: NOW })
  registry = addAccount(registry, "gemma",
    { label: "Work", profileId: profile2, now: NOW }).registry
  const [first, work] = registry.sites.gemma.accounts
  return { registry, profile1, profile2, first, work }
}
// Fixture browser: a real headless Chromium page whose HTML matches
// the reviewed Gemma map (composer/send/new-chat/model picker), served
// by route fulfilment so the page URL is the site URL. No network,
// no live website, no sign-in.
const FIXTURE_HTML = `<!doctype html><html><body>
<textarea aria-label="Ask Gemma AI"></textarea>
<button aria-label="Send message">Send</button>
<button aria-label="Start a new chat from the sidebar">New</button>
<button aria-haspopup="menu" aria-expanded="false" aria-controls="menu" id="trigger">Model X</button>
<div id="menu" role="menu" hidden>
  <div role="menuitem">Model X</div>
  <div role="menuitem">Model Y</div>
</div>
<script>
  const trigger = document.getElementById("trigger")
  const menu = document.getElementById("menu")
  const setOpen = (open) => {
    menu.hidden = !open
    trigger.setAttribute("aria-expanded", String(open))
  }
  trigger.addEventListener("click", () => setOpen(menu.hidden))
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setOpen(false)
  })
</script></body></html>`
// Real-Chromium fixture tests run wherever Playwright Chromium is
// installed (local + browser CI); unit CI without a browser skips
// them instead of failing on a missing executable.
const { chromium: fixtureChromium } = await import("playwright-core")
const CHROMIUM_AVAILABLE = existsSync(fixtureChromium.executablePath())
const fixtureTest = test.skipIf(!CHROMIUM_AVAILABLE)
// One shared fixture browser for the whole file: isolation lives in
// the per-runtime browser contexts below, so launching a fresh
// Chromium per test only multiplied the slowest, most load-sensitive
// step (a launch stall consumed an entire 30 s test budget under
// parallel load). Contexts/routes/cookies stay per-test.
let sharedBrowserPromise = null
function sharedBrowser() {
  sharedBrowserPromise ??= import("playwright-core")
    .then(({ chromium }) => chromium.launch({ headless: true }))
  return sharedBrowserPromise
}
afterAll(async () => {
  if (sharedBrowserPromise)
    await (await sharedBrowserPromise).close().catch(() => {})
})
async function fixtureRuntime(siteId = "gemma") {
  const browser = await sharedBrowser()
  const runtime = new BrowserRuntime(siteId)
  // Fixture events must not write to (or queue on the lock of) the
  // owner's real diagnostics file: under parallel test lanes that
  // shared lock stalled bound authorize/confirm past the test
  // timeout. Bug-monitor recording itself is covered by its own
  // suite; these tests assert account binding only.
  runtime.bugMonitor = async () => {}
  const seen = { profiles: [], added: [], closed: 0, navigations: [] }
  runtime.context = async (profile) => {
    seen.profiles.push(profile)
    const context = await browser.newContext()
    await context.route("https://gemmaai.online/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: FIXTURE_HTML }))
    const page = await context.newPage()
    const goto = page.goto.bind(page)
    page.goto = async (url, options) => {
      seen.navigations.push(url)
      return goto(url, options)
    }
    const addCookies = context.addCookies.bind(context)
    context.addCookies = async (rows) => { seen.added.push(rows); return addCookies(rows) }
    const close = context.close.bind(context)
    context.close = async () => { seen.closed++; return close() }
    return context
  }
  // Dispose closes this runtime's contexts only; the shared fixture
  // browser is closed once in afterAll.
  return { runtime, seen }
}
async function confirmHelper(runtime, flow) {
  const helperUrl = [...runtime.helpers][0].url
  const response = await fetch(helperUrl, {
    method: "POST", headers: { origin: new URL(helperUrl).origin }
  })
  if (!response.ok) throw new Error(`helper confirm failed: ${response.status}`)
  return flow.callback()
}

fixtureTest("bound authorize browser method opens only the account profile and mints an account credential", { timeout: 30_000 }, async () => {
  const { work, profile2, profile1 } = fixtureRegistry()
  const { runtime, seen } = await fixtureRuntime()
  try {
    const flow = await runtime.authorize("browser", undefined,
      { accountId: work.id, profileId: profile2 })
    expect(seen.profiles).toEqual([profile2])
    expect(seen.profiles).not.toContain(profile1)
    const result = await confirmHelper(runtime, flow)
    expect(result.type).toBe("success")
    expect(result.access).toBe(profile2)
    expect(result.accountId).toBe(work.id)
    expect(result.refresh).toBe(`browser:gemma:account:${work.id}`)
    // The credential identifies its account and no other.
    const auth = { type: "oauth", access: result.access, refresh: result.refresh, accountId: work.id }
    expect(profileOf(auth, "gemma", work.id)).toBe(profile2)
    expect(profileOf(auth, "gemma", randomUUID())).toBeNull()
    expect(profileOf(auth, "gemma")).toBeNull() // never serves the legacy entry
    expect(profileOf(auth, "duckai", work.id)).toBeNull()
  } finally { await runtime.dispose() }
})

fixtureTest("bound cookie import replaces the session in a nonempty account profile", { timeout: 30_000 }, async () => {
  await tmpRoot(async (root) => {
    const previous = process.env.MAXROUTER_BROWSER_DIR
    process.env.MAXROUTER_BROWSER_DIR = root
    try {
      const { work, profile2 } = fixtureRegistry()
      await mkdir(join(root, "gemma", profile2), { recursive: true })
      await writeFile(join(root, "gemma", profile2, "session"), "x")
      const { runtime, seen } = await fixtureRuntime()
      try {
        const flow = await runtime.authorize("cookie-paste", "session=fixture-only",
          { accountId: work.id, profileId: profile2 })
        const result = await flow.callback()
        expect(result.type).toBe("success")
        expect(result.access).toBe(profile2)
        expect(seen.added).toHaveLength(1)
      } finally { await runtime.dispose() }
    } finally {
      if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
      else process.env.MAXROUTER_BROWSER_DIR = previous
    }
  })
})

fixtureTest("bound authorize cookie-paste applies only into the account profile", { timeout: 30_000 }, async () => {
  const { work, profile2 } = fixtureRegistry()
  const { runtime, seen } = await fixtureRuntime()
  try {
    const flow = await runtime.authorize("cookie-paste", "session=fixture-only",
      { accountId: work.id, profileId: profile2 })
    const result = await flow.callback()
    expect(result.type).toBe("success")
    expect(result.access).toBe(profile2)
    expect(result.accountId).toBe(work.id)
    expect(seen.profiles).toEqual([profile2])
    expect(seen.added).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain("fixture-only")
  } finally { await runtime.dispose() }
})

fixtureTest("bound authorize strict validation and pending-flow account isolation", { timeout: 30_000 }, async () => {
  const { first, work, profile1, profile2 } = fixtureRegistry()
  const { runtime, seen } = await fixtureRuntime()
  try {
    for (const bad of [
      { accountId: work.id }, { profileId: profile2 },
      { accountId: "Work", profileId: profile2 },
      { accountId: work.id, profileId: "not-a-profile" },
      { accountId: work.id, profileId: profile2, email: "a@b.example" },
      { accountId: work.id, profileId: work.id },
      "work", 2, []
    ])
      await expect(runtime.authorize("browser", undefined, bad))
        .rejects.toThrow("BROWSER_ACCOUNT_INVALID")
    expect(seen.profiles).toEqual([])
    // A pending bound flow is never handed to another account or legacy.
    const flow = await runtime.authorize("browser", undefined,
      { accountId: work.id, profileId: profile2 })
    await expect(runtime.authorize("browser", undefined,
      { accountId: first.id, profileId: profile1 }))
      .rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
    await expect(runtime.authorize("browser"))
      .rejects.toThrow("BROWSER_SIGN_IN_IN_PROGRESS")
    expect(await runtime.authorize("browser", undefined,
      { accountId: work.id, profileId: profile2 })).toBe(flow)
    for (const helper of runtime.helpers) helper.cancel()
    await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
  } finally { await runtime.dispose() }
})

fixtureTest("bound authorize cancel/failure never deletes the registered account profile", { timeout: 30_000 }, async () => {
  await tmpRoot(async (root) => {
    const previous = process.env.MAXROUTER_BROWSER_DIR
    process.env.MAXROUTER_BROWSER_DIR = root
    const { work, profile2 } = fixtureRegistry()
    const dir = join(root, "gemma", profile2)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, "marker"), "keep")
    const { runtime } = await fixtureRuntime()
    try {
      const flow = await runtime.authorize("browser", undefined,
        { accountId: work.id, profileId: profile2 })
      for (const helper of runtime.helpers) helper.cancel()
      await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
      expect(existsSync(join(dir, "marker"))).toBe(true)
    } finally {
      await runtime.dispose()
      if (previous === undefined) delete process.env.MAXROUTER_BROWSER_DIR
      else process.env.MAXROUTER_BROWSER_DIR = previous
    }
  })
})

test("provider bound entry authorize works for both methods; other credential never serves", async () => {
  const { registry, work, profile1, profile2 } = fixtureRegistry()
  const plugin = accountSitePlugins(registry)
    .find((fn) => fn.accountId === work.id)
  expect(plugin.providerRoute).toBe(`maxrouter-gemma--${work.id}`)
  const hooks = await plugin({})
  try {
    expect(hooks.auth.methods).toHaveLength(2)
    expect(hooks.auth.methods[0].label).toContain("Work")
    expect(hooks.auth.methods[1].label).toContain("Work")
    // Another account's credential (legacy form, other profile) and a
    // bound credential naming another account both refuse.
    await expect(hooks.provider.models({}, { auth: {
      type: "oauth", access: profile1, refresh: "browser:gemma" } }))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    await expect(hooks.provider.models({}, { auth: {
      type: "oauth", access: profile2,
      refresh: `browser:gemma:account:${randomUUID()}` } }))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
  } finally { await hooks.dispose() }
})

test("CLI accounts: legacy migrates in place on add, max five, sixth refused, no UUID output", async () => {
  await tmpRoot(async (root) => {
    const legacyProfile = randomUUID()
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({ gemma: legacyProfile }),
      profileRoot: join(root, "browser")
    })
    const lines = [], errors = []
    const run = (argv) => runAccountsCli(argv, {
      management, log: (t) => lines.push(t), reportError: (t) => errors.push(t)
    })
    expect(await run(["add", "gemma", "--label", "Work"])).toBe(0)
    let registry = await store.load()
    expect(registry.sites.gemma.accounts).toHaveLength(2)
    expect(registry.sites.gemma.accounts[0].profileId).toBe(legacyProfile)
    expect(registry.sites.gemma.accounts[0].slot).toBe(1)
    expect(registry.sites.gemma.accounts[1].slot).toBe(2)
    for (const label of ["Three", "Four", "Five"])
      expect(await run(["add", "gemma", "--label", label])).toBe(0)
    expect(await run(["add", "gemma", "--label", "Six"])).toBe(1)
    expect(errors.join("\n")).toContain("ACCOUNT_LIMIT_REACHED")
    registry = await store.load()
    expect(registry.sites.gemma.accounts).toHaveLength(5)
    expect(await run(["list", "gemma"])).toBe(0)
    expect(await run(["list", "gemma", "--json"])).toBe(0)
    const output = lines.join("\n")
    expect(output).toContain("Work")
    expect(output).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/)
    expect(output).not.toContain(root)
    expect(output).not.toContain("@")
  })
})

test("CLI accounts rename/enable/disable/set-active/remove guards", async () => {
  await tmpRoot(async (root) => {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: join(root, "browser")
    })
    const lines = [], errors = []
    const run = (argv) => runAccountsCli(argv, {
      management, log: (t) => lines.push(t), reportError: (t) => errors.push(t)
    })
    expect(await run(["add", "gemma", "--label", "Work"])).toBe(0)
    expect(await run(["add", "gemma", "--label", "Home"])).toBe(0)
    expect(await run(["rename", "gemma", "2", "Personal"])).toBe(0)
    expect(await run(["set-active", "gemma", "2"])).toBe(0)
    // Active account cannot be removed; remove needs confirm + profile choice.
    expect(await run(["remove", "gemma", "2", "--confirm", "--keep-profile"])).toBe(1)
    expect(errors.join("\n")).toContain("ACCOUNT_ACTIVE")
    expect(await run(["remove", "gemma", "1"])).toBe(1)
    expect(await run(["remove", "gemma", "1", "--confirm"])).toBe(1)
    expect(await run(["remove", "gemma", "1", "--keep-profile"])).toBe(1)
    expect((await store.load()).sites.gemma.accounts).toHaveLength(2)
    expect(await run(["disable", "gemma", "2"])).toBe(0)
    expect(await run(["enable", "gemma", "2"])).toBe(0)
    // Disabling the active account promoted slot 1; switch back.
    expect(await run(["set-active", "gemma", "2"])).toBe(0)
    const before = (await store.load()).sites.gemma.accounts
    const removedProfile = before.find((a) => a.slot === 1).profileId
    const profileDir = join(root, "browser", "gemma", removedProfile)
    await mkdir(profileDir, { recursive: true })
    expect(await run(["remove", "gemma", "1", "--confirm", "--keep-profile"])).toBe(0)
    expect(existsSync(profileDir)).toBe(true) // kept: never deleted without explicit flag
    expect((await store.load()).sites.gemma.accounts.map((a) => a.label))
      .toEqual(["Personal"])
    expect(lines.join("\n")).not.toContain(removedProfile)
    // Explicit delete removes only that profile.
    expect(await run(["add", "gemma", "--label", "Temp"])).toBe(0)
    const temp = (await store.load()).sites.gemma.accounts
      .find((a) => a.label === "Temp")
    const tempDir = join(root, "browser", "gemma", temp.profileId)
    await mkdir(tempDir, { recursive: true })
    expect(await run(["remove", "gemma", String(temp.slot),
      "--confirm", "--delete-profile"])).toBe(0)
    expect(existsSync(tempDir)).toBe(false)
    // Unknown site / selector / label refusals are precise.
    expect(await run(["add", "openrouter"])).toBe(1)
    expect(await run(["rename", "gemma", "9", "X"])).toBe(1)
    expect(await run(["add", "gemma", "--label", "person@example.com"])).toBe(1)
  })
})

test("CLI connect --account binds authorize and never overwrites the legacy connection", async () => {
  expect(connectionArgs([])).toEqual({ mode: "browser", account: null })
  expect(connectionArgs(["--google"])).toEqual({ mode: "google", account: null })
  expect(connectionArgs(["--account", "2"])).toEqual({ mode: "browser", account: "2" })
  expect(connectionArgs(["--cookies", "--account", "2"]))
    .toEqual({ mode: "cookies", account: "2" })
  expect(connectionArgs(["--account"])).toBeNull()
  expect(connectionArgs(["--google", "--cookies"])).toBeNull()
  expect(connectionArgs(["--account", "2", "--account", "3"])).toBeNull()
  await tmpRoot(async (root) => {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: join(root, "browser")
    })
    await management.add("gemma", { label: "One" })
    const added = await management.add("gemma", { label: "Work" })
    const workProfile = (await store.load()).sites.gemma.accounts
      .find((a) => a.id === added.account.accountId).profileId
    const calls = []
    const fakeRuntime = {
      authorize: async (mode, inline, bound) => {
        calls.push([mode, inline, bound])
        return {
          url: "http://127.0.0.1/helper", instructions: "fixture",
          callback: async () => ({
            type: "success", access: bound.profileId,
            refresh: `browser:gemma:account:${bound.accountId}`,
            accountId: bound.accountId, method: mode
          })
        }
      },
      dispose: async () => {}
    }
    let saved = 0, deleted = 0
    const lines = []
    const code = await runConnection("gemma", "browser", {
      account: "2", management,
      runtimeFactory: () => fakeRuntime,
      saveConnection: async () => { saved++; return {} },
      deleteProfile: async () => { deleted++ },
      log: (t) => lines.push(t), reportError: () => {}
    })
    expect(code).toBe(0)
    expect(calls).toEqual([["browser", undefined,
      { accountId: added.account.accountId, profileId: workProfile }]])
    expect(saved).toBe(0) // registry already registers the profile
    expect(deleted).toBe(0)
    expect(lines.join("\n")).not.toContain(workProfile)
    // Unknown account refuses before any runtime is created.
    let created = 0
    const bad = await runConnection("gemma", "browser", {
      account: "9", management,
      runtimeFactory: () => { created++; return fakeRuntime },
      log: () => {}, reportError: () => {}
    })
    expect(bad).toBe(1)
    expect(created).toBe(0)
  })
})

async function mcpClient(harness) {
  const server = createMcpServer(harness)
  const client = new Client({ name: "fixture", version: "0.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return { client, close: async () => { await client.close(); await server.close() } }
}
const toolJson = (result) => JSON.parse(result.content[0].text)

test("MCP maxrouter_accounts management + alias, strict schema, connect next step", async () => {
  await tmpRoot(async (root) => {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const harness = await createAccountBrowserHarness({
      connections: {}, accountRegistryStore: store,
      runtimeFactory: () => ({ dispose: async () => {} })
    })
    const { client, close } = await mcpClient(harness)
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name)
      expect(tools).toContain("maxrouter_accounts")
      expect(tools).not.toContain("multiverse_accounts")
      const schema = MCP_TOOLS.find((t) => t.name === "maxrouter_accounts").inputSchema
      expect(schema.additionalProperties).toBe(false)
      expect(schema.properties.action.enum).toEqual(
        ["list", "add", "rename", "enable", "disable", "set-active", "remove", "connect"])

      const added = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "add", site: "gemma", label: "Work" }
      }))
      expect(added.account).toMatchObject({ label: "Work", slot: 1, enabled: true })
      const accountId = added.account.accountId
      expect(JSON.stringify(added)).not.toContain("profileId")

      const listed = toolJson(await client.callTool({
        name: "maxrouter_accounts", arguments: { action: "list", site: "gemma" }
      }))
      expect(listed.sites[0].accounts.map((a) => a.accountId)).toEqual([accountId])
      // Running harness sees the new account without restart.
      expect(harness.listSites().find((s) => s.id === "gemma").accounts)
        .toHaveLength(1)

      const connect = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "connect", site: "gemma", account: accountId, method: "browser" }
      }))
      expect(connect.interactive).toBe(true)
      expect(connect.cliCommand).toBe("maxrouter connect gemma --account 1")
      expect(connect.hostNextStep).toContain("Work")
      const connectCookies = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "connect", site: "gemma", account: accountId, method: "cookie-paste" }
      }))
      expect(connectCookies.hostNextStep).toContain("Paste own site cookies")
      expect(JSON.stringify(connectCookies)).not.toContain("session=")

      // Strict per-action fields and remove guards.
      for (const args of [
        { action: "add", site: "gemma", account: accountId },
        { action: "rename", site: "gemma", account: accountId },
        { action: "remove", site: "gemma", account: accountId },
        { action: "remove", site: "gemma", account: accountId, confirm: true },
        { action: "remove", site: "gemma", account: accountId, profileDisposition: "delete" },
        { action: "list", site: "gemma", label: "x" },
        { action: "enable", site: "gemma", account: "Work" },
        { action: "bogus", site: "gemma" }
      ]) {
        const result = await client.callTool({ name: "maxrouter_accounts", arguments: args })
        expect(result.isError).toBe(true)
      }
      expect((await store.load()).sites.gemma.accounts).toHaveLength(1)

      const renamed = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "rename", site: "gemma", account: accountId, label: "Personal" }
      }))
      expect(renamed.account.label).toBe("Personal")
      const disabled = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "disable", site: "gemma", account: accountId }
      }))
      expect(disabled.account.enabled).toBe(false)
      // Disabled account connect refuses precisely.
      const refused = await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "connect", site: "gemma", account: accountId }
      })
      expect(refused.isError).toBe(true)
      expect(toolJson(refused).error).toContain("ACCOUNT_DISABLED")
    } finally { await close(); await harness.dispose() }
  })
})

test("newly added account appears on harness reload and OpenCode2 setup reload", async () => {
  await tmpRoot(async (root) => {
    const file = join(root, "accounts.json")
    const store = new AccountRegistryStore({ file })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: join(root, "browser")
    })
    await management.add("gemma", { label: "One" })
    const work = await management.add("gemma", { label: "Work" })
    // DSH shares createAccountBrowserHarness: a fresh harness (host
    // reload/restart) lists the new account and routes it explicitly.
    const harness = await createAccountBrowserHarness({
      connections: {}, accountRegistryStore: new AccountRegistryStore({ file }),
      accountConnected: () => true,
      runtimeFactory: () => ({ dispose: async () => {} })
    })
    try {
      const gemma = harness.listSites().find((s) => s.id === "gemma")
      expect(gemma.accounts.map((a) => a.label)).toEqual(["One", "Work"])
      expect(gemma.accounts[1].providerRoute)
        .toBe(`maxrouter-gemma--${work.account.accountId}`)
    } finally { await harness.dispose() }
    // OpenCode 2.x setup (host reload) registers the slot-2 entry.
    const registry = await new AccountRegistryStore({ file }).load()
    const providers = []
    const ctx = {
      // Isolated-profile account gating is the subject; the
      // existing-browser default entries are not account-gated.
      options: { existingBrowser: false },
      integration: {
        transform: async (fn) => fn({
          update: (id, cb) => { const d = { id, name: id }; cb(d) },
          method: { update: () => {}, list: () => [], remove() {} },
          list: () => [], get: () => undefined, remove() {}
        }),
        connection: { active: async () => undefined }, reload: async () => {}
      },
      provider: {
        transform: async (fn) => fn({
          add: (p) => providers.push(p), list: () => [], get: () => undefined,
          update() {}, remove() {},
          models: { set() {}, update() {}, remove() {} }
        }),
        reload: async () => {}
      },
      model: { reload: async () => {} },
      session: { hook: async () => ({ dispose: async () => {} }) },
      aisdk: { hook: async () => {} },
      event: { subscribe: async function* () {} }
    }
    const cleanup = await setup(ctx, undefined, { accountRegistry: registry })
    try {
      const ids = providers.map((p) => p.info?.id ?? p.id)
      expect(ids).toContain(`maxrouter-gemma--${work.account.accountId}`)
      // Gemma slot 1 (enabled) legacy entry + the slot-2 account.
      // The other seven sites have no slot 1 in this registry, so
      // their legacy entries register nothing once a registry exists.
      expect(ids).toContain("gemma")
      expect(providers).toHaveLength(2)
    } finally { await cleanup() }
  })
})

test("management guards: sixth account, duplicate label, in-use and active removal", async () => {
  await tmpRoot(async (root) => {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: join(root, "browser")
    })
    for (let i = 1; i <= 5; i++) await management.add("arena", { label: `A${i}` })
    await expect(management.add("arena", { label: "A6" }))
      .rejects.toThrow("ACCOUNT_LIMIT_REACHED")
    await expect(management.rename("arena", "2", "A1"))
      .rejects.toThrow("ACCOUNT_LABEL_IN_USE")
    await expect(management.remove("arena", "1",
      { confirm: true, profileDisposition: "retain" }))
      .rejects.toThrow("ACCOUNT_ACTIVE")
    await expect(management.remove("arena", "2", { profileDisposition: "retain" }))
      .rejects.toThrow("ACCOUNT_CONFIRM_REQUIRED")
    await expect(management.remove("arena", "2", { confirm: true }))
      .rejects.toThrow("ACCOUNT_PROFILE_DISPOSITION_REQUIRED")
    // Other sites are independent: arena full does not block gemma.
    const gemma = await management.add("gemma", { label: "Work" })
    expect(gemma.account.slot).toBe(1)
    expect(listAccounts(await store.load(), "arena")).toHaveLength(5)
  })
})

fixtureTest("bound google authorize stays manual on the account profile; un-offered google refuses", { timeout: 30_000 }, async () => {
  const { work, profile2 } = fixtureRegistry()
  const { runtime, seen } = await fixtureRuntime("gemma")
  try {
    const flow = await runtime.authorize("google", undefined,
      { accountId: work.id, profileId: profile2 })
    expect(seen.profiles).toEqual([profile2])
    expect(flow.instructions).toContain("Manual Google sign-in")
    const result = await confirmHelper(runtime, flow)
    expect(result).toMatchObject({
      type: "success", access: profile2, accountId: work.id, method: "google",
      refresh: `browser:gemma:account:${work.id}`
    })
  } finally { await runtime.dispose() }
  // Duck.ai offers no Google: bound google refuses, no fallback started.
  const duck = await fixtureRuntime("duckai")
  try {
    await expect(duck.runtime.authorize("google", undefined,
      { accountId: work.id, profileId: profile2 }))
      .rejects.toThrow("BROWSER_GOOGLE_NOT_AVAILABLE")
    expect(duck.seen.profiles).toEqual([])
  } finally { await duck.runtime.dispose() }
})

test("in-use account removal refuses under a held lease (MCP remove keep/delete)", async () => {
  await tmpRoot(async (root) => {
    const file = join(root, "accounts.json")
    const harness = await createAccountBrowserHarness({
      connections: {},
      accountRegistryStore: new AccountRegistryStore({ file }),
      runtimeFactory: () => ({ dispose: async () => {} })
    })
    const { client, close } = await mcpClient(harness)
    try {
      const add = async (label) => toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "add", site: "gemma", label }
      })).account
      const one = await add("One")
      const work = await add("Work")
      const lease = harness.accountLeases.acquire("gemma", work.accountId)
      const refused = await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "remove", site: "gemma", account: work.accountId,
          confirm: true, profileDisposition: "delete" }
      })
      expect(refused.isError).toBe(true)
      expect(toolJson(refused).error).toContain("ACCOUNT_IN_USE")
      lease.release()
      const removed = toolJson(await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "remove", site: "gemma", account: work.accountId,
          confirm: true, profileDisposition: "retain" }
      }))
      expect(removed.removed.label).toBe("Work")
      expect(removed.profileRetained).toBe(true)
      expect(removed.profileDeleted).toBe(false)
      expect(JSON.stringify(removed)).not.toContain("profileId")
      expect(harness.listSites().find((s) => s.id === "gemma").accounts
        .map((a) => a.accountId)).toEqual([one.accountId])
      // Sixth account through MCP refuses at the registry bound.
      for (const label of ["A2", "A3", "A4", "A5"]) await add(label)
      const sixth = await client.callTool({
        name: "maxrouter_accounts",
        arguments: { action: "add", site: "gemma", label: "A6" }
      })
      expect(sixth.isError).toBe(true)
      expect(toolJson(sixth).error).toContain("ACCOUNT_LIMIT_REACHED")
    } finally { await close(); await harness.dispose() }
  })
})

test("Magpie/V1 slot exports: 32 predeclared, absent/disabled register nothing, present binds", async () => {
  const names = Object.keys(v1Face)
  expect(names).toHaveLength(40) // eight legacy + 8 sites x slots 2-5
  expect(v1Face.default).toBeUndefined()
  for (const prefix of ["DuckAI", "G4F", "AskAI", "T3Chat", "Gemma", "Infinall", "Arena"])
    for (const slot of [2, 3, 4, 5])
      expect(typeof v1Face[`${prefix}Account${slot}Plugin`]).toBe("function")
  const { registry, work, profile2 } = fixtureRegistry()
  // Present slot 2 (Work): bound entry, ui3 route, bound authorize labels.
  const hooks = await v1Face.GemmaAccount2Plugin({}, { accountRegistry: registry })
  try {
    expect(hooks.auth.provider).toBe(`maxrouter-gemma--${work.id}`)
    expect(hooks.provider.id).toBe(`maxrouter-gemma--${work.id}`)
    expect(hooks.auth.methods).toHaveLength(2)
    expect(hooks.auth.methods[0].label).toContain("Work")
    const cfg = { provider: {} }
    await hooks.config(cfg)
    expect(cfg.provider[`maxrouter-gemma--${work.id}`].name)
      .toBe("MaxRouter · Gemma AI · Work")
    // Another account's credential never serves the slot entry.
    await expect(hooks.provider.models({}, { auth: {
      type: "oauth", access: randomUUID(), refresh: "browser:gemma" } }))
      .rejects.toThrow("BROWSER_LOGIN_REQUIRED")
    expect(JSON.stringify(cfg)).not.toContain(profile2)
  } finally { await hooks.dispose() }
  // Absent slots and other sites: empty hooks, no provider/sign-in.
  for (const fn of [v1Face.GemmaAccount3Plugin, v1Face.ArenaAccount2Plugin,
    v1Face.DuckAIAccount5Plugin])
    expect(await fn({}, { accountRegistry: registry })).toEqual({})
  // Disabled slot registers nothing.
  const { setAccountEnabled } = await import("../../src/browser/accounts.mjs")
  const disabled = setAccountEnabled(registry, "gemma", work.id, false, { now: NOW }).registry
  expect(await v1Face.GemmaAccount2Plugin({}, { accountRegistry: disabled }))
    .toEqual({})
  // Corrupt registry: no slot entry, legacy eight unaffected.
  expect(await v1Face.GemmaAccount2Plugin({}, { accountRegistry: { bogus: true } }))
    .toEqual({})
  const legacy = await v1Face.GemmaPlugin({})
  try { expect(legacy.auth.provider).toBe("gemma") }
  finally { await legacy.dispose() }
  // Slot factory guards.
  expect(() => accountSlotPlugin("gemma", 1)).toThrow("BROWSER_ACCOUNT_INVALID")
  expect(() => accountSlotPlugin("gemma", 6)).toThrow("BROWSER_ACCOUNT_INVALID")
  expect(() => accountSlotPlugin("openrouter", 2)).toThrow("UNKNOWN_SITE")
})

test("Magpie slot entry reads the durable registry store when called", async () => {
  await tmpRoot(async (root) => {
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: join(root, "browser")
    })
    await management.add("gemma", { label: "One" })
    // Before slot 2 exists: nothing registers.
    expect(await v1Face.GemmaAccount2Plugin({}, { accountRegistryStore: store }))
      .toEqual({})
    const work = await management.add("gemma", { label: "Work" })
    // Same export, called again (host reload): now bound to Work.
    const hooks = await v1Face.GemmaAccount2Plugin({}, { accountRegistryStore: store })
    try {
      expect(hooks.auth.provider)
        .toBe(`maxrouter-gemma--${work.account.accountId}`)
    } finally { await hooks.dispose() }
  })
})

test("durable uncertain work blocks disable, set-active away and remove cross-process", async () => {
  await tmpRoot(async (root) => {
    const browserRoot = join(root, "browser")
    const store = new AccountRegistryStore({ file: join(root, "accounts.json") })
    const management = new AccountManagement({
      store, connections: () => ({}), profileRoot: browserRoot
    })
    await management.add("duckai", { label: "One" })
    await management.add("duckai", { label: "Two" })
    const accounts = (await store.load()).sites.duckai.accounts
    const one = accounts.find((a) => a.slot === 1)
    const profileDir = join(browserRoot, "duckai", one.profileId)
    await mkdir(profileDir, { recursive: true })
    await writeFile(join(profileDir, "Cookies"), "fixture")
    const { CheckpointStore } = await import("../../src/browser/checkpoint.mjs")
    const { messageKeys } = await import("../../src/browser/conversations.mjs")
    const checkpoints = new CheckpointStore({ root: browserRoot })
    const created = await checkpoints.create({
      siteId: "duckai", profileId: one.profileId,
      conversationKey: "fixture-session", agent: "fixture",
      modelId: "ui-fixture", phase: "ready",
      messageKeys: messageKeys([{ role: "user", content: "fixture" }])
    })
    await checkpoints.transition("duckai", created.checkpointId, "dispatch-pending")
    // A fresh management instance (CLI / another host process shape,
    // no in-process leases) must still refuse all three mutations.
    const otherProcess = new AccountManagement({
      store: new AccountRegistryStore({ file: join(root, "accounts.json") }),
      connections: () => ({}), profileRoot: browserRoot
    })
    await expect(otherProcess.setActive("duckai", 2)).rejects.toThrow("ACCOUNT_IN_USE")
    await expect(otherProcess.setEnabled("duckai", 1, false)).rejects.toThrow("ACCOUNT_IN_USE")
    await expect(otherProcess.remove("duckai", 1,
      { confirm: true, profileDisposition: "delete" })).rejects.toThrow("ACCOUNT_IN_USE")
    const afterSite = (await store.load()).sites.duckai
    const after = afterSite.accounts
    expect(after).toHaveLength(2)
    expect(afterSite.activeAccountId).toBe(one.id)
    expect(after.find((a) => a.slot === 1).enabled).toBe(true)
    expect(existsSync(join(profileDir, "Cookies"))).toBe(true)
  })
})
