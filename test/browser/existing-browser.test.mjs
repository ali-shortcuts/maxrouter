import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_EXTENSION_KEY,
  EXISTING_BROWSER_SITES, NativeMessageDecoder, encodeNativeMessage,
  existingBrowserExtensionIdFromKey, existingBrowserPaths,
  existingBrowserSocketPath, existingBrowserVersionSkew,
  listenExistingBrowserIpc,
  nativeHostManifest, tokenMatches, validateExistingBrowserCommand,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import {
  parseExistingBrowserSetupArgs, setupExistingBrowser
} from "../../src/browser/existing-browser-setup.mjs"

describe("existing-browser mode", () => {
  test("closed eight-site allowlist and command shape", () => {
    expect(Object.keys(EXISTING_BROWSER_SITES)).toHaveLength(8)
    expect(validateExistingBrowserCommand({ type: "open-site", requestId: "request-1", siteId: "arena" }).siteId).toBe("arena")
    expect(() => validateExistingBrowserCommand({ type: "open-site", requestId: "request-1", siteId: "evil" })).toThrow()
    expect(() => validateExistingBrowserCommand({ type: "open-site", requestId: "request-1", siteId: "arena", url: "https://evil.example" })).toThrow()
    expect(() => validateExistingBrowserCommand({ type: "eval", requestId: "request-1", siteId: "arena" })).toThrow()
  })
  test("response cannot smuggle URL query, title, cookies, or another origin", () => {
    expect(validateExistingBrowserResponse({ requestId: "request-1", ok: true, siteId: "arena", origin: "https://arena.ai", state: "challenge", session: "browser-managed", guidance: "manual-verification" }, "request-1").state).toBe("challenge")
    expect(() => validateExistingBrowserResponse({ requestId: "request-1", ok: true, siteId: "arena", origin: "https://evil.example" }, "request-1")).toThrow()
    expect(() => validateExistingBrowserResponse({ requestId: "request-1", ok: true, cookie: "x" }, "request-1")).toThrow()
  })
  test("native framing round-trips split chunks", () => {
    const frame = encodeNativeMessage({ type: "ping", requestId: "request-1" })
    const decoder = new NativeMessageDecoder()
    expect(decoder.push(frame.subarray(0, 3))).toEqual([])
    expect(decoder.push(frame.subarray(3))).toEqual([{ type: "ping", requestId: "request-1" }])
  })
  test("token compare and native manifest are exact", () => {
    const token = "a".repeat(64)
    expect(tokenMatches(token, token)).toBe(true)
    expect(tokenMatches("b".repeat(64), token)).toBe(false)
    expect(nativeHostManifest({ extensionId: "a".repeat(32), hostPath: "/tmp/host" }).allowed_origins)
      .toEqual([`chrome-extension://${"a".repeat(32)}/`])
    expect(() => nativeHostManifest({ extensionId: "*", hostPath: "/tmp/host" })).toThrow()
  })
  test("unix socket path shortens deterministically past the sun_path limit", () => {
    // Short natural path is kept exactly.
    // A Unix socket path is POSIX-shaped on every host.
    expect(existingBrowserSocketPath("/tmp/mr/data", {}))
      .toBe("/tmp/mr/data/existing-browser.sock")
    // Deep data dir: natural path would exceed sun_path and bind
    // would fail EINVAL (native host exits, CLI sees unknown state).
    const deep = "/home/someone/workspace/maxrouter-arena-urgent/evidence/home/.local/share/maxrouter/browser"
    const shortened = existingBrowserSocketPath(deep, { TMPDIR: "/tmp" })
    expect(Buffer.byteLength(shortened)).toBeLessThanOrEqual(100)
    expect(shortened.endsWith("/existing-browser.sock")).toBe(true)
    expect(shortened).toContain("/tmp/maxrouter-")
    // Deterministic for the same dataDir (CLI and native host must
    // agree) and distinct across dataDirs.
    expect(existingBrowserSocketPath(deep, { TMPDIR: "/tmp" })).toBe(shortened)
    expect(existingBrowserSocketPath(`${deep}-other`, { TMPDIR: "/tmp" }))
      .not.toBe(shortened)
    // existingBrowserPaths applies the same shortening.
    const paths = existingBrowserPaths({
      platform: "linux",
      env: {
        MAXROUTER_CONFIG_DIR: "/tmp/mr-config",
        MAXROUTER_BROWSER_DIR: deep, TMPDIR: "/tmp"
      }
    })
    expect(paths.ipcPath).toBe(shortened)
    // Windows keeps the named pipe regardless of path length.
    expect(existingBrowserPaths({
      platform: "win32",
      env: {
        MAXROUTER_CONFIG_DIR: "/tmp/mr-config",
        MAXROUTER_BROWSER_DIR: deep
      }
    }).ipcPath).toContain("maxrouter-existing-browser")
  })
  test("manifest key pins the extension ID independent of folder path", async () => {
    const manifest = JSON.parse(await readFile(new URL("../../extension/manifest.json", import.meta.url), "utf8"))
    expect(manifest.key).toBe(EXISTING_BROWSER_EXTENSION_KEY)
    expect(existingBrowserExtensionIdFromKey(manifest.key))
      .toBe(EXISTING_BROWSER_EXTENSION_ID)
    expect(EXISTING_BROWSER_EXTENSION_ID).toMatch(/^[a-p]{32}$/)
    expect(() => existingBrowserExtensionIdFromKey("not base64!!")).toThrow()
    // Setup: --extension-id is optional (pinned identity), a
    // supplied matching ID parses, duplicates/unknown flags refuse.
    expect(parseExistingBrowserSetupArgs([]))
      .toEqual({ extensionId: null, browser: "chrome" })
    expect(parseExistingBrowserSetupArgs(
      ["--extension-id", EXISTING_BROWSER_EXTENSION_ID, "--browser", "edge"]))
      .toEqual({ extensionId: EXISTING_BROWSER_EXTENSION_ID, browser: "edge" })
    expect(parseExistingBrowserSetupArgs(["--nope"])).toBeNull()
  })
  test("setup refuses a non-pinned extension ID precisely, writes nothing", async () => {
    await expect(setupExistingBrowser({
      extensionId: "a".repeat(32), browser: "chrome",
      env: { MAXROUTER_CONFIG_DIR: "/tmp/mr-ext-id-mismatch-config" },
      home: "/tmp/mr-ext-id-mismatch-home", platform: "linux",
      execPath: process.execPath, packageRoot: process.cwd()
    })).rejects.toThrow("EXISTING_BROWSER_EXTENSION_ID_MISMATCH")
    await expect(setupExistingBrowser({
      extensionId: "not-an-id", browser: "chrome",
      env: { MAXROUTER_CONFIG_DIR: "/tmp/mr-ext-id-mismatch-config" },
      home: "/tmp/mr-ext-id-mismatch-home", platform: "linux",
      execPath: process.execPath, packageRoot: process.cwd()
    })).rejects.toThrow("EXISTING_BROWSER_EXTENSION_ID_INVALID")
  })
  test("ping version handshake names skew instead of failing generically", () => {
    const ping = { requestId: "request-1", ok: true, state: "ready",
      extensionId: EXISTING_BROWSER_EXTENSION_ID,
      extensionVersion: "0.4", hostVersion: "0.4" }
    expect(validateExistingBrowserResponse(ping, "request-1", "ping"))
      .toMatchObject({ extensionVersion: "0.4", hostVersion: "0.4" })
    // Identity/version fields are ping-only, shapes are closed.
    expect(() => validateExistingBrowserResponse(
      { ...ping, siteId: "arena" }, "request-1", "site-state")).toThrow()
    expect(() => validateExistingBrowserResponse(
      { ...ping, extensionVersion: "0.4.0" }, "request-1", "ping")).toThrow()
    expect(() => validateExistingBrowserResponse(
      { ...ping, extensionId: "z".repeat(32) }, "request-1", "ping")).toThrow()
    expect(existingBrowserVersionSkew({ clientVersion: "0.4",
      extensionId: EXISTING_BROWSER_EXTENSION_ID,
      extensionVersion: "0.4", hostVersion: "0.4" }))
      .toMatchObject({ versionSkew: false, identityMismatch: false })
    expect(existingBrowserVersionSkew({ clientVersion: "0.5",
      extensionId: EXISTING_BROWSER_EXTENSION_ID,
      extensionVersion: "0.4", hostVersion: "0.5" }))
      .toMatchObject({ versionSkew: true, identityMismatch: false,
        extensionVersion: "0.4" })
    // Identity is part of skew: a wrong/stale extension copy with
    // matching versions is never a clean result.
    expect(existingBrowserVersionSkew({ clientVersion: "0.4",
      extensionId: "a".repeat(32),
      extensionVersion: "0.4", hostVersion: "0.4" }))
      .toMatchObject({ versionSkew: true, identityMismatch: true,
        expectedExtensionId: EXISTING_BROWSER_EXTENSION_ID })
    // A peer too old to report identity or a version is skew,
    // labelled unknown, and an identity mismatch.
    expect(existingBrowserVersionSkew({ clientVersion: "0.4" }))
      .toMatchObject({ versionSkew: true, identityMismatch: true,
        extensionVersion: "unknown", hostVersion: "unknown" })
    // Content-script version rides only on tab-state replies, in a
    // closed display-version shape.
    const state = { requestId: "request-1", ok: true, siteId: "arena",
      origin: "https://arena.ai", state: "ready",
      session: "browser-managed", guidance: "none",
      contentExtensionVersion: "0.4" }
    expect(validateExistingBrowserResponse(state, "request-1",
      "site-state")).toMatchObject({ contentExtensionVersion: "0.4" })
    expect(validateExistingBrowserResponse(state, "request-1",
      "open-site")).toMatchObject({ contentExtensionVersion: "0.4" })
    expect(() => validateExistingBrowserResponse(state, "request-1",
      "ping")).toThrow()
    expect(() => validateExistingBrowserResponse(
      { ...state, contentExtensionVersion: "0.4.0" }, "request-1",
      "site-state")).toThrow()
  })
  test("extension permissions are only native messaging, tabs, and eight site hosts", async () => {
    const manifest = JSON.parse(await readFile(new URL("../../extension/manifest.json", import.meta.url), "utf8"))
    expect(manifest.permissions.sort()).toEqual(["nativeMessaging", "tabs"])
    expect(manifest.host_permissions).toHaveLength(8)
    expect(manifest.host_permissions).not.toContain("<all_urls>")
    expect(JSON.stringify(manifest)).not.toMatch(/cookies|debugger|webRequest|scripting/)
    const background = await readFile(new URL("../../extension/background.js", import.meta.url), "utf8")
    const content = await readFile(new URL("../../extension/content.js", import.meta.url), "utf8")
    expect(background).toContain("chrome.tabs.create")
    expect(content).not.toMatch(/document\.cookie|localStorage|sessionStorage/)
    expect(content).toContain("login-required")
    expect(background).toContain('session: "browser-managed"')
    // The content script's version is wired through tabState, not
    // dropped: background forwards only the closed shape.
    expect(background).toContain("contentExtensionVersion")
    expect(content).toContain("extensionVersion")
  })
})

import { ArenaAuthPlugin, DuckAIPlugin, GemmaPlugin, DeepSeekChatPlugin, G4FPlugin } from "../../index.mjs"

describe("existing-browser Magpie route (simulated extension)", () => {
  const catalogues = {
    duckai: [{ label: "GPT-6 Luna", value: "gpt-6-luna" }],
    gemma: [{ label: "Gemma 4 26B", value: "Gemma 4 26B" }],
    arena: [{ label: "Max Router", value: "Max Router" },
      { label: "claude-fixture-1", value: "claude-fixture-1" }],
    deepseek: [{ label: "DeepSeek Chat (Search on)", value: "deepseek-chat:search-on+deepthink-off" }]
  }
  for (const [siteId, plugin] of [["duckai", DuckAIPlugin],
    ["gemma", GemmaPlugin], ["arena", ArenaAuthPlugin],
    ["deepseek", DeepSeekChatPlugin]]) {
    test(`${siteId}: connect, discover, chat, follow-up in one tab`, async () => {
      const commands = []
      let turns = 0
      const sender = async (command) => {
        commands.push(command)
        if (command.type === "open-site")
          return { requestId: command.requestId, ok: true, siteId,
            state: "ready", created: false, session: "browser-managed",
            guidance: "none" }
        if (command.type === "discover-models")
          return { requestId: command.requestId, ok: true,
            models: catalogues[siteId], dispatched: false }
        if (command.type === "chat-turn") {
          turns++
          return { requestId: command.requestId, ok: true,
            text: turns === 1 ? "OK" : "FOLLOWUP", dispatched: true }
        }
        throw new Error("unexpected command")
      }
      const hooks = await plugin({}, { existingBrowser: true,
        existingBrowserSender: sender })
      expect(hooks.auth.methods[0].label)
        .toBe("Connect website · existing browser tab")
      expect(hooks.auth.methods[1].label).toContain("no cookie paste")
      expect(hooks.auth.methods[1].prompts).toBeUndefined()
      const flow = await hooks.auth.methods[0].authorize()
      const credential = await flow.callback()
      expect(credential.refresh).toBe(`browser:${siteId}:existing-browser`)
      const auth = { type: "oauth", access: credential.access,
        refresh: credential.refresh }
      const models = await hooks.provider.models(null, { auth })
      const rows = Object.values(models)
      expect(rows.length).toBe(catalogues[siteId].length)
      expect(rows[0].tool_call).toBe(false)
      const loader = await hooks.auth.loader(async () => auth)
      for (const [prompt, expected] of [["first", "OK"],
        ["second", "FOLLOWUP"]]) {
        const response = await loader.fetch(
          "https://multiverse-browser.invalid/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: rows[0].id,
              messages: [{ role: "user", content: prompt }] })
          })
        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body.choices[0].message.content).toBe(expected)
      }
      const chats = commands.filter((c) => c.type === "chat-turn")
      expect(chats.map((c) => c.prompt)).toEqual(["first", "second"])
      expect(chats.every((c) => c.siteId === siteId)).toBe(true)
      expect(commands.filter((c) => c.type === "open-site")).toHaveLength(1)
      await hooks.dispose()
    })
  }
  test("unsupported site opens its tab, then fails closed, zero dispatch", async () => {
    const commands = []
    const hooks = await G4FPlugin({}, { existingBrowser: true,
      existingBrowserSender: async (command) => {
        commands.push(command)
        if (command.type === "open-site")
          return { requestId: command.requestId, ok: true, siteId: "g4f",
            state: "ready", created: true,
            session: "browser-managed", guidance: "none" }
        throw new Error("must not discover or dispatch")
      } })
    await expect(hooks.auth.methods[0].authorize())
      .rejects.toThrow("EXISTING_BROWSER_SITE_UNSUPPORTED")
    expect(commands.map((command) => command.type)).toEqual(["open-site"])
    await hooks.dispose()
  })
  test("protocol rejects arbitrary URL, oversized prompt, smuggled reply", () => {
    expect(() => validateExistingBrowserCommand({ type: "chat-turn",
      requestId: "request-1", siteId: "arena",
      model: { label: "Max Router", value: "Max Router" },
      prompt: "hi", timeoutMs: 30000, url: "https://evil.example" }))
      .toThrow()
    expect(() => validateExistingBrowserCommand({ type: "chat-turn",
      requestId: "request-1", siteId: "arena",
      model: { label: "Max Router", value: "Max Router" },
      prompt: "x".repeat(120001), timeoutMs: 30000 })).toThrow()
    expect(() => validateExistingBrowserResponse({ requestId: "request-1",
      ok: true, text: "OK", dispatched: true, cookie: "x" },
      "request-1", "chat-turn")).toThrow()
  })
})

test("layout failure reply carries the exact inner stage; planted stages refuse", () => {
  const reply = validateExistingBrowserResponse({
    requestId: "request-1", ok: false, siteId: "deepseek",
    error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
    errorStage: "deepseek-composer" }, "request-1", "discover-models")
  expect(reply.errorStage).toBe("deepseek-composer")
  expect(() => validateExistingBrowserResponse({
    requestId: "request-1", ok: false, siteId: "deepseek",
    error: "BROWSER_LAYOUT_CHANGED", dispatched: false,
    errorStage: "secret prompt text" }, "request-1", "discover-models"))
    .toThrow()
  expect(() => validateExistingBrowserResponse({
    requestId: "request-1", ok: true, siteId: "deepseek",
    models: [], errorStage: "composer" }, "request-1", "discover-models"))
    .toThrow()
})

// PID reuse: an ancient IPC bind lock naming a live PID must not
// report OCCUPIED forever; the lock is held only while binding.
test.skipIf(process.platform === "win32")(
  "ancient IPC lock naming a live PID is reclaimed, not occupied forever",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-ipc-lock-"))
    const ipcPath = join(dir, "ipc", "existing-browser.sock")
    const server = createServer()
    try {
      const { mkdir } = await import("node:fs/promises")
      await mkdir(join(dir, "ipc"), { recursive: true, mode: 0o700 })
      const ancient = new Date(Date.now() - 120_000)
      await writeFile(`${ipcPath}.lock`,
        JSON.stringify({ pid: process.pid, at: ancient.getTime() }),
        { mode: 0o600 })
      await utimes(`${ipcPath}.lock`, ancient, ancient)
      expect(await listenExistingBrowserIpc(server, ipcPath)).toBe(true)
    } finally {
      await new Promise((resolve) => server.close(resolve))
      await rm(dir, { recursive: true, force: true })
    }
  })
