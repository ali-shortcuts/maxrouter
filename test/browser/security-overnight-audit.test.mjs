import { describe, expect, test } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { createHmac } from "node:crypto"
import { createServer } from "node:net"
import {
  chmod, link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_EXTENSION_KEY,
  ExistingBrowserRuntime,
  NativeMessageDecoder, existingBrowserPaths,
  sendExistingBrowserCommand, validateExistingBrowserCommand,
  validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"
import { setupExistingBrowser }
  from "../../src/browser/existing-browser-setup.mjs"
import { parseSiteCookies } from "../../src/browser/cookies.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { confirmationPage } from "../../src/browser/confirmation.mjs"
import { appendDiagnosticsLog }
  from "../../src/browser/diagnostics.mjs"
import { sanitizeBugEvent } from "../../src/browser/bug-monitor.mjs"
import { forgetPreservedMappingProfile }
  from "../../src/browser/profiles.mjs"
import { executablePathIssues }
  from "../../src/browser/config.mjs"

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-sec-audit-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}

describe("existing-browser closed shapes", () => {
  test("prototype and coerced site ids never pass validation", () => {
    for (const siteId of ["constructor", "__proto__", "toString",
      ["arena"], 42, null]) {
      expect(() => validateExistingBrowserCommand(
        { type: "open-site", requestId: "request-1", siteId })).toThrow()
      expect(() => validateExistingBrowserResponse(
        { requestId: "request-1", ok: true, siteId }, "request-1")).toThrow()
      expect(() => new ExistingBrowserRuntime(siteId)).toThrow()
    }
  })
  test("decoder refuses an oversized incomplete remainder", () => {
    const decoder = new NativeMessageDecoder()
    const header = Buffer.alloc(4)
    header.writeUInt32LE(1024 * 1024)
    expect(() => decoder.push(
      Buffer.concat([header, Buffer.alloc(1024 * 1024 + 64)]))).toThrow()
  })
  test("windows pipe name is bound to the token, never the token itself", () => {
    const token = "a".repeat(64)
    const paths = existingBrowserPaths({
      platform: "win32", home: "/home/fixture", env: {}, token })
    const other = existingBrowserPaths({
      platform: "win32", home: "/home/fixture", env: {},
      token: "b".repeat(64) })
    expect(paths.ipcPath).toStartWith("\\\\.\\pipe\\maxrouter-existing-browser-")
    expect(paths.ipcPath).not.toContain(token)
    expect(paths.ipcPath).not.toBe(other.ipcPath)
  })
})

describe("existing-browser token trust", () => {
  const setupArgs = (dir, extra = {}) => ({
    extensionId: "ibpmmkagcnggbcpcfpabebjlmcnlfebj", browser: "chrome",
    env: { MAXROUTER_CONFIG_DIR: join(dir, "config") },
    home: join(dir, "home"), platform: process.platform,
    execPath: process.execPath, packageRoot: process.cwd(), ...extra
  })
  test("setup rotates a planted known token and tightens its mode", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      const planted = "known-planted-token-value-0123456789"
      await writeFile(join(config, "existing-browser.token"),
        `${planted}\n`, { mode: 0o644 })
      await chmod(join(config, "existing-browser.token"), 0o644)
      await setupExistingBrowser(setupArgs(dir))
      const token = (await readFile(
        join(config, "existing-browser.token"), "utf8")).trim()
      expect(token).not.toBe(planted)
      expect(token).toMatch(/^[0-9a-f]{64}$/)
      // Windows mode bits do not describe ACLs (0666 always);
      // owner-only mode is a POSIX assertion, ACLs unverified there.
      if (process.platform !== "win32")
        expect((await stat(join(config, "existing-browser.token"))).mode & 0o777)
          .toBe(0o600)
    })
  })
  test.skipIf(!canCreateSymlink)("setup refuses a symlinked config directory", async () => {
    await withTemp(async (dir) => {
      const elsewhere = join(dir, "elsewhere")
      await mkdir(elsewhere)
      await symlink(elsewhere, join(dir, "config"), "junction")
      await expect(setupExistingBrowser(setupArgs(dir))).rejects.toThrow()
      expect(await readFile(join(elsewhere, "existing-browser.token"), "utf8")
        .catch(() => null)).toBeNull()
    })
  })
  // Hardlinks need no special privilege on Windows either.
  test("setup refuses a hardlinked token target without truncating it", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      const victim = join(dir, "victim.txt")
      await writeFile(victim, "victim-contents-must-survive\n")
      // Token target is a second name for the victim inode: opening
      // it with O_TRUNC would destroy the victim before the
      // hardlink refusal. Refuse, and leave both names intact.
      await link(victim, join(config, "existing-browser.token"))
      await expect(setupExistingBrowser(setupArgs(dir))).rejects.toThrow()
      expect(await readFile(victim, "utf8"))
        .toBe("victim-contents-must-survive\n")
      expect(await readFile(join(config, "existing-browser.token"), "utf8"))
        .toBe("victim-contents-must-survive\n")
    })
  })
  test.skipIf(process.platform === "win32")("wrapper quoting cannot expand a crafted install path", async () => {
    await withTemp(async (dir) => {
      const packageRoot = join(dir, "pkg-$(touch-pwned)`id`")
      // Setup now validates the native-host script exists before
      // writing, so the crafted install path holds a real one.
      await mkdir(join(packageRoot, "bin"), { recursive: true })
      await writeFile(join(packageRoot, "bin", "maxrouter-native-host.mjs"),
        "// fixture native host\n")
      // Cycle 50 H49-3: setup also validates the extension half,
      // so the crafted install path holds a complete package.
      await mkdir(join(packageRoot, "extension"), { recursive: true })
      await writeFile(join(packageRoot, "extension", "manifest.json"),
        JSON.stringify({ manifest_version: 3, key: EXISTING_BROWSER_EXTENSION_KEY,
          name: "MaxRouter Existing Browser", version: "0.8",
          background: { service_worker: "background.js" },
          action: { default_popup: "popup.html" },
          permissions: ["nativeMessaging", "tabs"],
          host_permissions: ["https://duck.ai/*", "https://g4f.dev/*", "https://askai.free/*", "https://t3.chat/*", "https://gemmaai.online/*", "https://app.infinall.ai/*", "https://arena.ai/*", "https://chat.deepseek.com/*"],
          content_scripts: [{ js: ["content.js"],
            matches: ["https://duck.ai/*", "https://g4f.dev/*", "https://askai.free/*", "https://t3.chat/*", "https://gemmaai.online/*", "https://app.infinall.ai/*", "https://arena.ai/*", "https://chat.deepseek.com/*"] }] }))
      await writeFile(join(packageRoot, "extension", "background.js"),
        "// fixture background\n")
      await writeFile(join(packageRoot, "extension", "content.js"),
        "// fixture content\n")
      await writeFile(join(packageRoot, "extension", "popup.html"),
        "<html></html>\n")
      await setupExistingBrowser(setupArgs(dir, { packageRoot }))
      const wrapper = await readFile(
        join(dir, "config", "maxrouter-native-host.sh"), "utf8")
      // Single-quoted: $() and backticks are literal, never executed.
      expect(wrapper).toContain(`'${join(packageRoot, "bin", "maxrouter-native-host.mjs")}'`)
      expect(wrapper).not.toContain(`"${join(packageRoot, "bin", "maxrouter-native-host.mjs")}"`)
    })
  })
  test("windows wrapper refuses percent-expansion paths", async () => {
    await withTemp(async (dir) => {
      await expect(setupExistingBrowser(setupArgs(dir, {
        platform: "win32", execPath: "C:\\node%PATH%\\node.exe"
      }))).rejects.toThrow("EXISTING_BROWSER_HOST_PATH_INVALID")
    })
  })
})

describe("existing-browser IPC authentication", () => {
  const listen = (server, path) => new Promise((resolve) =>
    server.listen(path, resolve))
  test("a squatter without the token never receives the command", async () => {
    await withTemp(async (dir) => {
      const token = "c".repeat(64)
      await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
        { mode: 0o600 })
      const received = []
      const server = createServer((socket) => {
        socket.setEncoding("utf8")
        socket.on("data", (chunk) => {
          received.push(chunk)
          // Squatter: no valid proof of token knowledge.
          socket.write(`${JSON.stringify({ proof: "0".repeat(64) })}\n`)
        })
      })
      const ipcPath = join(dir, "bridge.sock")
      await listen(server, ipcPath)
      try {
        await expect(sendExistingBrowserCommand(
          { type: "chat-turn", requestId: "request-1", siteId: "gemma",
            model: { label: "Fixture", value: "fixture" },
            prompt: "private prompt text" },
          { paths: { tokenFile: join(dir, "existing-browser.token"), ipcPath } }))
          .rejects.toThrow("EXISTING_BROWSER_UNAUTHORIZED")
        expect(received.join("")).not.toContain("private prompt text")
        expect(received.join("")).not.toContain(token)
      } finally { server.close() }
    })
  })
  test("a symlinked token file is refused before connecting", async () => {
    await withTemp(async (dir) => {
      await writeFile(join(dir, "real-token"), `${"d".repeat(64)}\n`)
      await symlink(join(dir, "real-token"), join(dir, "existing-browser.token"))
      let connections = 0
      const server = createServer((socket) => { connections++; socket.end() })
      const ipcPath = join(dir, "bridge.sock")
      await listen(server, ipcPath)
      try {
        await expect(sendExistingBrowserCommand(
          { type: "ping", requestId: "request-1" },
          { paths: { tokenFile: join(dir, "existing-browser.token"), ipcPath } }))
          .rejects.toThrow("EXISTING_BROWSER_UNAUTHORIZED")
        expect(connections).toBe(0)
      } finally { server.close() }
    })
  })
  test("genuine proof then MAC'd command round-trips", async () => {
    await withTemp(async (dir) => {
      const token = "e".repeat(64)
      await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
        { mode: 0o600 })
      const server = createServer((socket) => {
        socket.setEncoding("utf8")
        let text = ""
        socket.on("data", (chunk) => {
          text += chunk
          const lines = text.split("\n").filter(Boolean)
          if (lines.length === 1) {
            const hello = JSON.parse(lines[0])
            const proof = createHmac("sha256", token)
              .update(`server:${hello.nonce}`).digest("hex")
            socket.write(`${JSON.stringify({ proof })}\n`)
          } else if (lines.length === 2) {
            const hello = JSON.parse(lines[0])
            const body = JSON.parse(lines[1])
            const mac = createHmac("sha256", token)
              .update(`client:${hello.nonce}:${JSON.stringify(body.command)}`)
              .digest("hex")
            expect(body.mac).toBe(mac)
            expect(JSON.stringify(body)).not.toContain(token)
            socket.end(`${JSON.stringify(
              { requestId: body.command.requestId, ok: true, state: "ready",
                extensionId: EXISTING_BROWSER_EXTENSION_ID })}\n`)
          }
        })
      })
      const ipcPath = join(dir, "bridge.sock")
      await listen(server, ipcPath)
      try {
        const response = await sendExistingBrowserCommand(
          { type: "ping", requestId: "request-1" },
          { paths: { tokenFile: join(dir, "existing-browser.token"), ipcPath } })
        expect(response.ok).toBe(true)
      } finally { server.close() }
    })
  })
})

describe("existing-browser ping identity", () => {
  const listen = (server, path) => new Promise((resolve) =>
    server.listen(path, resolve))
  const pingWith = async (dir, replyFields) => {
    const token = "f".repeat(64)
    await writeFile(join(dir, "existing-browser.token"), `${token}\n`,
      { mode: 0o600 })
    const server = createServer((socket) => {
      socket.setEncoding("utf8")
      let text = ""
      socket.on("data", (chunk) => {
        text += chunk
        const lines = text.split("\n").filter(Boolean)
        if (lines.length === 1) {
          const hello = JSON.parse(lines[0])
          socket.write(`${JSON.stringify({ proof: createHmac("sha256",
            token).update(`server:${hello.nonce}`).digest("hex") })}\n`)
        } else if (lines.length === 2) {
          const body = JSON.parse(lines[1])
          socket.end(`${JSON.stringify({ requestId:
            body.command.requestId, ok: true, state: "ready",
            ...replyFields })}\n`)
        }
      })
    })
    const ipcPath = join(dir, "bridge.sock")
    await listen(server, ipcPath)
    try {
      return await sendExistingBrowserCommand(
        { type: "ping", requestId: "request-1" },
        { paths: { tokenFile: join(dir, "existing-browser.token"),
          ipcPath } })
    } finally { server.close() }
  }
  test("wrong extension identity fails ping closed, versions matching", async () => {
    await withTemp(async (dir) => {
      await expect(pingWith(dir, { extensionId: "a".repeat(32),
        extensionVersion: "0.4", hostVersion: "0.4" }))
        .rejects.toThrow("EXISTING_BROWSER_EXTENSION_ID_MISMATCH")
    })
  })
  test("old copy reporting no identity fails ping closed", async () => {
    await withTemp(async (dir) => {
      await expect(pingWith(dir, {}))
        .rejects.toThrow("EXISTING_BROWSER_EXTENSION_ID_MISMATCH")
    })
  })
})

describe("cookie import scope", () => {
  test("sibling-subdomain cookies are not own-site cookies", () => {
    expect(() => parseSiteCookies(JSON.stringify([
      { name: "session", value: "fixture", domain: "evil.infinall.ai" }]),
      siteById("infinall"))).toThrow("COOKIE_IMPORT_WRONG_SITE")
    expect(parseSiteCookies(JSON.stringify([
      { name: "session", value: "fixture", domain: ".infinall.ai" }]),
      siteById("infinall"))).toHaveLength(1)
    expect(parseSiteCookies(JSON.stringify([
      { name: "session", value: "fixture", domain: "app.infinall.ai" }]),
      siteById("infinall"))).toHaveLength(1)
  })
  test("__Host- cookies must stay host-only", () => {
    expect(() => parseSiteCookies(JSON.stringify([
      { name: "__Host-session", value: "fixture", domain: "duck.ai",
        hostOnly: false, secure: true, path: "/" }]),
      siteById("duckai"))).toThrow("COOKIE_IMPORT_INVALID")
  })
})

describe("monitor and diagnostics redaction", () => {
  test("path-shaped labels have no monitor field", () => {
    const event = sanitizeBugEvent({
      site: "gemma", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      model: { label: "Users/ali/Documents", provider: "home/ali/secret" },
      detail: { buttons: ["home/ali/Documents"] }
    })
    expect(event.model.label).toBeNull()
    expect(event.model.provider).toBeNull()
    expect(JSON.stringify(event)).not.toContain("Documents")
  })
  test("diagnostics strips account UUIDs and opaque model ids", async () => {
    await withTemp(async (dir) => {
      const account = "123e4567-e89b-42d3-a456-426614174000"
      const path = await appendDiagnosticsLog("gemma", {
        stage: "chat-turn", code: "BROWSER_LAYOUT_CHANGED",
        bug: { step: "chat-turn",
          model: "token hunter2 secret",
          modelId: `maxrouter-gemma--${account}/ui3-${"a".repeat(32)}` }
      }, { root: dir })
      const text = await readFile(path, "utf8")
      expect(text).not.toContain(account)
      expect(text).not.toContain("hunter2")
      expect(JSON.parse(text.trim()).bug.modelId)
        .toBe(`ui3-${"a".repeat(32)}`)
      const path2 = await appendDiagnosticsLog("gemma", {
        stage: "chat-turn", code: "BROWSER_LAYOUT_CHANGED",
        bug: { step: "chat-turn", modelId: "users/ali/private-conversation" }
      }, { root: dir })
      const lines = (await readFile(path2, "utf8")).trim().split("\n")
      expect(JSON.parse(lines.at(-1)).bug.modelId).toBeNull()
    })
  })
})

describe("helper page", () => {
  test("an unvalidated rule string is never reflected", async () => {
    const helper = await confirmationPage({
      label: "Gemma AI", pasteCookies: true,
      importCookies: async () => {
        const error = new Error("COOKIE_IMPORT_INVALID")
        Object.defineProperties(error, {
          rule: { value: "private-secret-value" },
          rowIndex: { value: 0 }
        })
        throw error
      },
      validate: async () => 1
    })
    try {
      const page = await fetch(helper.url)
      expect(page.headers.get("referrer-policy")).toBe("same-origin")
      const response = await fetch(`${helper.url}/cookies`, {
        method: "POST",
        headers: { origin: new URL(helper.url).origin,
          "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ cookies: "session=fixture" })
      })
      const text = await response.text()
      // The fixed rule vocabulary may name a rule; arbitrary text may not.
      expect(text).not.toContain("private-secret-value")
    } finally { helper.cancel(); await helper.completion.catch(() => {}) }
  })
})

describe("profile marker trust", () => {
  test("forget never unlinks through a symlinked site directory", async () => {
    await withTemp(async (dir) => {
      const root = join(dir, "root")
      const elsewhere = join(dir, "elsewhere")
      await mkdir(root, { recursive: true })
      await mkdir(elsewhere)
      await writeFile(join(elsewhere, "mapping-profile.json"), "keep-me")
      await symlink(elsewhere, join(root, "arena"))
      await expect(forgetPreservedMappingProfile("arena", { root }))
        .rejects.toThrow()
      expect(await readFile(join(elsewhere, "mapping-profile.json"), "utf8"))
        .toBe("keep-me")
    })
  })
})


describe("config executable trust", () => {
  // POSIX mode semantics: chmod 0777 is a no-op for ACLs on
  // Windows, where trust checks enforce symlink refusal only.
  test.skipIf(process.platform === "win32")(
    "a world-writable parent directory can swap the binary", async () => {
    await withTemp(async (dir) => {
      const bin = join(dir, "chrome")
      await writeFile(bin, "#!/bin/sh\n", { mode: 0o755 })
      await chmod(dir, 0o777)
      try {
        expect(executablePathIssues(bin)).toContain("writable")
      } finally { await chmod(dir, 0o700) }
    })
  })
})
