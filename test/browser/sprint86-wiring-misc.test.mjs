// Sprint 86 wiring-misc lane regressions (fixture evidence only).
// A1 residual, P3, P11, H20-8, H20-10, H77-15, H77-21, H77-20,
// H81-7 profiles leg, H73-7, H73-6, H26-10, Q11, Q12.
// Already-fixed verdicts pinned where cheap: H26-5/H26-7/Q10 are
// covered by their own lanes' tests and re-verified by reading.
import { describe, expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { runConnection } from "../../src/browser/connection-command.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { BrowserHarness } from "../../src/browser/harness.mjs"
import { addAccount, createAccountRegistry }
  from "../../src/browser/accounts.mjs"
import { acquireFileLock, releaseFileLock }
  from "../../src/browser/file-lock.mjs"
import { ensureProfileRootMigrated } from "../../src/browser/profiles.mjs"
import { projectModelRecords } from "../../index.mjs"
import { createModelIdentity } from "../../src/browser/model-identity.mjs"
import { listedModelInfos }
  from "../../integrations/deepseek-harness/bridge.ts"
import { setup } from "../../opencode2.mjs"
import {
  listenExistingBrowserIpc, sendExistingBrowserCommand,
  existingBrowserPaths
} from "../../src/browser/existing-browser.mjs"

const PROFILE_A = "123e4567-e89b-42d3-a456-426614174000"
const PROFILE_B = "123e4567-e89b-42d3-a456-426614174001"
const ACCOUNT_A = "223e4567-e89b-42d3-a456-426614174000"

async function withTmp(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "maxrouter-s86w-"))
  try { return await run(root) }
  finally { await fs.rm(root, { recursive: true, force: true }) }
}
async function withEnv(vars, run) {
  const prior = {}
  for (const [key, value] of Object.entries(vars)) {
    prior[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try { return await run() }
  finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe("A1 residual: candidate page resolution is profile-bound", () => {
  test("another profile's page is never handed to the driver", async () => {
    const runtime = new BrowserRuntime("arena", {})
    try {
      const pageA = { isClosed: () => false, tag: "a" }
      const pageB = { isClosed: () => false, tag: "b" }
      runtime.connectedPages.set(PROFILE_B, pageB)
      runtime.cataloguePages.set(PROFILE_B, pageB)
      // Unbound: fail closed, never profile-blind first page.
      expect(runtime.arenaCandidatePage()).toBeNull()
      runtime.bindArenaProfile(PROFILE_A)
      expect(runtime.arenaCandidatePage()).toBeNull()
      runtime.connectedPages.set(PROFILE_A, pageA)
      expect(runtime.arenaCandidatePage()).toBe(pageA)
      expect(runtime.arenaCandidatePage(PROFILE_B)).toBe(pageB)
    } finally { await runtime.dispose() }
  })
})

describe("P3: legacy reconnect reuses the saved connection profile", () => {
  test("authorize mints no duplicate profile over connections.json", async () => {
    await withTmp(async (root) => {
      const browser = join(root, "browser")
      const config = join(root, "config")
      await fs.mkdir(browser, { recursive: true, mode: 0o700 })
      await fs.mkdir(config, { recursive: true, mode: 0o700 })
      await fs.writeFile(join(config, "connections.json"),
        JSON.stringify({ connections: { gemma: PROFILE_A } }),
        { mode: 0o600 })
      await withEnv({
        MAXROUTER_BROWSER_DIR: browser,
        MAXROUTER_CONFIG_DIR: config, HOME: root,
      }, async () => {
        const runtime = new BrowserRuntime("gemma", {})
        const seen = []
        runtime.context = async (profile) => {
          seen.push(profile)
          const target = siteById("gemma")
          const page = { url: () => target.url,
            goto: async () => ({ status: () => 200 }),
            bringToFront: async () => {},
            locator: () => ({ filter: () => ({ count: async () => 0 }) }) }
          const pages = [page]
          return { pages: () => pages, newPage: async () => {
              const helper = { url: () => helper.target || "about:blank",
                goto: async (url) => { helper.target = url
                  return { status: () => 200 } },
                bringToFront: async () => {}, close: async () => {},
                once: () => {}, off: () => {} }
              pages.push(helper); return helper },
            close: async () => {}, once: () => {}, off: () => {},
            setDefaultTimeout: () => {}, on: () => {} }
        }
        try {
          const flow = await runtime.authorize("browser")
          for (const helper of runtime.helpers) helper.cancel()
          await flow.callback().catch(() => {})
          expect(seen).toEqual([PROFILE_A])
        } finally { await runtime.dispose() }
      })
    })
  })
})

describe("P11: connected needs real profile content", () => {
  test("empty dir, file and symlink read not-connected", async () => {
    await withTmp(async (root) => {
      const browser = join(root, "browser")
      const added = addAccount(createAccountRegistry(), "gemma",
        { label: "Work" })
      const account = added.registry.sites.gemma.accounts[0]
      await withEnv({ MAXROUTER_BROWSER_DIR: browser }, async () => {
        const harness = new BrowserHarness({
          connections: {}, accountRegistry: added.registry,
          runtimeFactory: () => ({ dispose: async () => {} }) })
        const dir = join(browser, "gemma", account.profileId)
        expect(harness.accountState("gemma", account))
          .toBe("not-connected")
        await fs.mkdir(dir, { recursive: true })
        expect(harness.accountState("gemma", account))
          .toBe("not-connected")
        await fs.writeFile(join(dir, "Preferences"), "{}")
        expect(harness.accountState("gemma", account))
          .toBe("connected")
        await fs.rm(dir, { recursive: true, force: true })
        await fs.writeFile(dir, "not a profile")
        expect(harness.accountState("gemma", account))
          .toBe("not-connected")
        await fs.rm(dir, { force: true })
        await fs.symlink(root, dir)
        expect(harness.accountState("gemma", account))
          .toBe("not-connected")
      })
    })
  })
})

describe("H20-8: bound connect revalidates after authorize", () => {
  test("account disabled during authorize saves nothing", async () => {
    const bound = { accountId: ACCOUNT_A, profileId: PROFILE_A }
    const management = {
      connectTarget: async () => ({
        bound, account: { label: "Work" } }),
      revalidateBound: async () => {
        throw Object.assign(new Error(
          "ACCOUNT_DISABLED: account Work was disabled on gemma "
          + "during Connect at innerStage bound-revalidate; "
          + "nothing was saved"),
          { code: "ACCOUNT_DISABLED",
            innerStage: "bound-revalidate" })
      },
    }
    const errors = []
    const code = await runConnection("gemma", "browser", {
      account: "1", management,
      runtimeFactory: () => ({
        authorize: async () => ({
          instructions: "fixture", url: "",
          callback: async () => ({ type: "success",
            access: PROFILE_A, accountId: ACCOUNT_A }) }),
        dispose: async () => {},
      }),
      saveConnection: async () => { throw new Error("must not save") },
      deleteProfile: async () => {},
      log: () => {}, reportError: (t) => errors.push(t),
    })
    expect(code).toBe(1)
    expect(errors.join("\n")).toContain("bound-revalidate")
  })
})

describe("H20-10: young-lock release cannot delete a successor", () => {
  test("release claims the exact inode; displaced lock survives", async () => {
    await withTmp(async (root) => {
      const file = join(root, "connections.json")
      const makeError = (kind, innerStage, detail, nextStep) =>
        Object.assign(new Error(detail), { kind, innerStage, nextStep })
      const lock = await acquireFileLock(file, fs, makeError)
      // Displace our lock and plant a successor before release:
      // the old token-check-then-unlink deleted the successor.
      await fs.unlink(`${file}.lock`)
      await fs.writeFile(`${file}.lock`, JSON.stringify(
        { pid: process.pid, at: Date.now(), token: "successor" }))
      expect(await releaseFileLock(file, fs, lock)).toBe(true)
      const owner = JSON.parse(await fs.readFile(`${file}.lock`, "utf8"))
      expect(owner.token).toBe("successor")
      // Normal release still removes our own lock cleanly.
      await fs.unlink(`${file}.lock`)
      const lock2 = await acquireFileLock(file, fs, makeError)
      expect(await releaseFileLock(file, fs, lock2)).toBe(false)
      expect(await fs.readdir(root)).toEqual([])
    })
  })
})

describe("H77-20/H81-7: migration lock symlink/dir never bricks", () => {
  test("symlink and empty-dir lock entries are cleared, migration runs", async () => {
    for (const kind of ["symlink", "dir"]) {
      await withTmp(async (root) => {
        const home = join(root, "home")
        const legacy = join(home, ".local", "share",
          "opencode-multiverse-auth", "browser")
        await fs.mkdir(join(legacy, "gemma", PROFILE_A),
          { recursive: true })
        const share = join(home, ".local", "share")
        const lockPath = join(share,
          ".maxrouter-browser-migration.lock")
        if (kind === "symlink") await fs.symlink(root, lockPath)
        else await fs.mkdir(lockPath)
        const result = await ensureProfileRootMigrated(
          { env: {}, home })
        expect(result.code).toBeNull()
        expect(result.migratedNow).toBe(true)
        // Lock released, no claim/candidate litter.
        const names = await fs.readdir(share)
        expect(names.filter((n) => n.includes("migration.lock")))
          .toEqual([])
      })
    }
  })
})

describe("H73-7: confirmation success settles on disconnect", () => {
  test("client destroys socket during validate; completion resolves", async () => {
    let releaseValidate
    const gate = new Promise((r) => { releaseValidate = r })
    const helper = await confirmationPage({
      label: "Gemma AI",
      validate: async () => { await gate; return 3 },
    })
    const url = new URL(helper.url)
    const socket = net.connect(Number(url.port), "127.0.0.1")
    await new Promise((r) => socket.once("connect", r))
    socket.write(`POST ${url.pathname} HTTP/1.1\r\n`
      + `Host: ${url.host}\r\nOrigin: ${url.origin}\r\n`
      + "Content-Length: 0\r\nConnection: close\r\n\r\n")
    await new Promise((r) => setTimeout(r, 100))
    socket.destroy()
    releaseValidate()
    const outcome = await Promise.race([
      helper.completion.then(() => "settled", () => "failed"),
      new Promise((r) => setTimeout(() => r("hung"), 3_000)),
    ])
    expect(outcome).toBe("settled")
  })
})

describe("H77-15: contradictory scope containers fail closed", () => {
  test("benign identity beside contradicting scope is dropped", () => {
    const identity = createModelIdentity({
      site: "arena", mode: "Chat", modality: "Text",
      value: "fixture-model", name: "Fixture Model" })
    const base = { id: identity.id, name: "Fixture Model",
      identity: { site: "arena", mode: "Chat", modality: "Text",
        provider: null, value: "fixture-model", kind: "named" } }
    expect(projectModelRecords([base], "arena")).toHaveLength(1)
    const contradicting = { ...base,
      scope: { site: "arena", mode: "Agent", modality: "Code",
        value: "fixture-model" } }
    expect(projectModelRecords([contradicting], "arena")).toEqual([])
    const otherSite = { ...base, site: "duckai" }
    expect(projectModelRecords([otherSite], "arena")).toEqual([])
    const agreeing = { ...base,
      scope: { site: "arena", mode: "Chat", modality: "Text",
        value: "fixture-model" } }
    expect(projectModelRecords([agreeing], "arena")).toHaveLength(1)
  })
})

describe("H77-21: catalogue name bound applies before stripping", () => {
  test("huge repeated-suffix name lists bounded and fast", () => {
    const identity = createModelIdentity({
      site: "duckai", value: "fixture", name: "Fixture" })
    const name = `Fixture${" (untested)".repeat(50_000)}`
    const started = Date.now()
    const listed = listedModelInfos("maxrouter-duckai",
      [{ id: identity.id, name }], Date.now(), null)
    expect(Date.now() - started).toBeLessThan(2_000)
    for (const row of listed) expect(row.name.length).toBeLessThanOrEqual(200)
  })
})

describe("H73-6: authorize after dispose mints no credential", () => {
  test("api authorize completing after cleanup refuses", async () => {
    let releaseAuthorize
    const gate = new Promise((r) => { releaseAuthorize = r })
    let method
    const ctx = {
      options: {},
      integration: {
        transform: async (fn) => fn({
          update: (id, cb) => cb({ id }),
          method: { update: (entry) => { method = entry } },
        }),
        connection: { active: async () => undefined },
      },
      provider: { transform: async (fn) => fn({ add() {} }),
        reload: async () => {} },
      model: { reload: async () => {} },
      session: { hook: async () => ({ dispose: async () => {} }) },
    }
    const provider = Object.assign(async () => ({
      config: async (cfg) => {
        cfg.provider.duckai = { name: "duckai",
          api: "https://multiverse-browser.invalid/v1", models: {} }
      },
      auth: { provider: "duckai",
        methods: [{ type: "oauth", label: "duckai",
          authorize: async () => ({
            url: "http://127.0.0.1/helper", instructions: "fixture",
            callback: async () => {
              await gate
              return { type: "success", access: PROFILE_A }
            } }) }],
        loader: async () => ({ fetch: async () => Response.json({}) }) },
      provider: { models: async () => ({}) },
      dispose: async () => {},
    }), { siteId: "duckai" })
    const cleanup = await setup(ctx, { Duck: provider }, {})
    const flow = await method.authorize({})
    await cleanup()
    releaseAuthorize()
    await expect(flow.callback).rejects.toThrow("BROWSER_RUNTIME_CLOSED")
  })
})

describe("Q11/Q12: IPC lock release identity + named socket errors", () => {
  test("release never deletes a successor lock", async () => {
    await withTmp(async (root) => {
      const dir = join(root, "ipc")
      await fs.mkdir(dir, { mode: 0o700 })
      const ipcPath = join(dir, "bridge.sock")
      const server = net.createServer(() => {})
      // Simulate a successor lock appearing while we bind: swap
      // the lock file inside the listen callback window by
      // replacing it after claim, before release runs.
      const listening = listenExistingBrowserIpc(server, ipcPath)
      // Wait for our lock, then replace it with a successor's.
      for (let i = 0; i < 100; i++) {
        try { await fs.lstat(`${ipcPath}.lock`); break }
        catch { await new Promise((r) => setTimeout(r, 10)) }
      }
      await fs.unlink(`${ipcPath}.lock`).catch(() => {})
      await fs.writeFile(`${ipcPath}.lock`,
        JSON.stringify({ pid: process.pid, at: Date.now() }))
      expect(await listening).toBe(true)
      const successor = await fs.readFile(`${ipcPath}.lock`, "utf8")
      expect(JSON.parse(successor).pid).toBe(process.pid)
      await new Promise((r) => server.close(r))
    })
  })

  test("zero-byte close reads NOT_CONNECTED, not UNAUTHORIZED", async () => {
    await withTmp(async (root) => {
      const config = join(root, "config")
      const data = join(root, "browser")
      await fs.mkdir(config, { recursive: true, mode: 0o700 })
      await fs.mkdir(data, { recursive: true, mode: 0o700 })
      const token = "a".repeat(64)
      await fs.writeFile(join(config, "existing-browser.token"),
        token, { mode: 0o600 })
      const paths = existingBrowserPaths({ env: {
        MAXROUTER_CONFIG_DIR: config, MAXROUTER_BROWSER_DIR: data } })
      const server = net.createServer((socket) => socket.destroy())
      // Bind through the production helper: when the data dir is deep
      // (long TMPDIR), ipcPath is shortened to a hashed temp subdir
      // that only listenExistingBrowserIpc creates/verifies; a raw
      // server.listen there fails ENOENT before the client is tested.
      expect(await listenExistingBrowserIpc(server, paths.ipcPath))
        .toBe(true)
      try {
        const error = await sendExistingBrowserCommand(
          { type: "ping", requestId: "request-1" }, { paths })
          .catch((e) => e)
        expect(error.code ?? error.message.split(":")[0])
          .toBe("EXISTING_BROWSER_NOT_CONNECTED")
        expect(error.innerStage).toBe("runtime-disposed")
        expect(error.notDispatched).toBe(true)
      } finally {
        await new Promise((r) => server.close(r))
        // A shortened ipcPath lives outside the temp root.
        await fs.unlink(paths.ipcPath).catch(() => {})
      }
    })
  })
})

describe("H26-10: DSH provider validated before harness load", () => {
  test("bad provider and listSites failure surface coded", async () => {
    let adapterModule = null
    try {
      adapterModule = await import(
        "../../integrations/deepseek-harness/index.ts")
    } catch (error) {
      if (!/@deepseek-ai\//.test(String(error?.message ?? error)))
        throw error
    }
    if (!adapterModule) return // DSH packages absent in unit matrix
    let harnessLoaded = false
    const adapter = new adapterModule.MaxRouterBrowserAdapter(
      Promise.resolve().then(() => {
        harnessLoaded = true
        return {
          listSites: () => { throw new Error("raw listSites boom /secret/path") },
          models: async () => ({ models: [] }),
          chat: async () => ({ text: "" }),
          lastDiscoveryError: () => null,
          dispose: async () => {},
        }
      }))
    const bad = await adapter.listModels("not-a-provider")
      .catch((e) => e)
    expect(bad.code).toMatch(/^MAXROUTER_/)
    expect(harnessLoaded).toBe(false)
    const wrapped = await adapter.listModels("maxrouter-duckai")
      .catch((e) => e)
    expect(wrapped.code).toMatch(/^MAXROUTER_/)
    expect(String(wrapped.message)).not.toContain("/secret/path")
    await adapter.dispose()
  })
})
