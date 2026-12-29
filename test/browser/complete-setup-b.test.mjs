// Lane D group B regressions: self-update integrity (M4-M7 +
// validation lows) and popup/skew (M2 + extension lows).
// Fixture evidence only: no live browser, network or Windows host.
import { describe, expect, test } from "bun:test"
import { createHash, createHmac } from "node:crypto"
import { gzipSync } from "node:zlib"
import {
  chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile
} from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import vm from "node:vm"
import {
  applyExtractedUpdate, handleSelfUpdateRequest, parseTarGz,
  validateSbom, withUpdateLock
} from "../../src/browser/self-update.mjs"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_EXTENSION_KEY,
  sendExistingBrowserCommand
} from "../../src/browser/existing-browser.mjs"
import { projectPopupStatus }
  from "../../src/browser/extension-popup.mjs"
import { buildInfo } from "../../src/core/version.mjs"

const sha256 = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function tarEntry(name, data, mode = "0000644") {
  const body = Buffer.from(data ?? "")
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write(`${mode}\0`, 100, 8, "ascii")
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`,
    124, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write("0", 156, 1, "ascii")
  header.write("ustar\0", 257, 6, "ascii")
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `,
    148, 8, "ascii")
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  body.copy(padded)
  return Buffer.concat([header, padded])
}
const tarGz = (entries) => gzipSync(Buffer.concat(
  [...entries, Buffer.alloc(1024)]))

function packageFiles(version, extra = {}) {
  return {
    "package/package.json": JSON.stringify(
      { name: "maxrouter", version: `${version}.0` }),
    "package/extension/manifest.json": JSON.stringify({
      manifest_version: 3, version,
      key: EXISTING_BROWSER_EXTENSION_KEY }),
    "package/extension/background.js": `// background ${version}\n`,
    "package/extension/content.js": `// content ${version}\n`,
    "package/extension/popup.html": `<!-- popup ${version} -->\n`,
    "package/extension/popup.js": `// popup ${version}\n`,
    "package/extension/update.js": `// update ${version}\n`,
    "package/extension/update.css": `/* update ${version} */\n`,
    "package/bin/maxrouter-native-host.mjs": `// host ${version}\n`,
    "package/bin/maxrouter.mjs": `// cli ${version}\n`,
    "package/bin/maxrouter-mcp.mjs": `// mcp ${version}\n`,
    "package/src/browser/self-update.mjs": `// self-update ${version}\n`,
    "package/src/browser/existing-browser.mjs": `// bridge ${version}\n`,
    "package/src/browser/extension-popup.mjs": `// popup-host ${version}\n`,
    "package/src/browser/profiles.mjs": `// profiles ${version}\n`,
    "package/src/browser/bug-monitor.mjs": `// monitor ${version}\n`,
    ...extra
  }
}
const sbomFor = (version) => Buffer.from(JSON.stringify({
  bomFormat: "CycloneDX", specVersion: "1.5",
  metadata: { component: { name: "maxrouter",
    version: `${version}.0`,
    purl: `pkg:npm/maxrouter@${version}.0` } },
  components: [] }))
const releaseJson = (version, tarball, sbom) => ({
  tag_name: `v${version}`, draft: false, prerelease: false,
  assets: [
    { name: `maxrouter-${version}.tgz`, size: tarball.length,
      digest: sha256(tarball),
      browser_download_url: "https://github.com/ali-shortcuts/maxrouter"
        + `/releases/download/v${version}/maxrouter-${version}.tgz` },
    { name: "sbom.cyclonedx.json", size: sbom.length,
      digest: sha256(sbom),
      browser_download_url: "https://github.com/ali-shortcuts/maxrouter"
        + `/releases/download/v${version}/sbom.cyclonedx.json` }
  ]
})
function fakeFetch(version, tarball, sbom, servedTarball = tarball) {
  return async (url) => {
    const text = String(url)
    if (text.endsWith("/releases/latest"))
      return new Response(
        JSON.stringify(releaseJson(version, tarball, sbom)),
        { status: 200 })
    if (text.endsWith(`maxrouter-${version}.tgz`))
      return new Response(servedTarball, { status: 200 })
    if (text.endsWith("sbom.cyclonedx.json"))
      return new Response(sbom, { status: 200 })
    return new Response("nope", { status: 404 })
  }
}
async function makeInstall(files) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-setup-b-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(files)) {
    const path = join(installRoot, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  return { root, installRoot, stateDir }
}
const installedFiles = (version, extra = {}) => Object.fromEntries(
  Object.entries(packageFiles(version, extra))
    .map(([rel, body]) => [rel.replace(/^package\//, ""), body]))
const asFiles = (raw) => Object.entries(raw)
  .map(([path, body]) => ({ path, data: Buffer.from(body) }))

describe("M4 executable bits survive self-update", () => {
  test.skipIf(process.platform === "win32")(
    "replaced bin keeps its mode; new archive-exec file is 0o755",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(installedFiles("0.6"))
      try {
        await chmod(join(installRoot, "bin/maxrouter.mjs"), 0o755)
        const files = asFiles(packageFiles("0.7", {
          "package/bin/new-tool.mjs": "// new tool\n",
          "package/extension/new-data.txt": "data\n"
        })).map((file) => ({ ...file,
          mode: file.path === "package/bin/new-tool.mjs"
            ? 0o755 : 0o644 }))
        await applyExtractedUpdate({ installRoot, stateDir, files,
          fromVersion: "0.6", toVersion: "0.7" })
        const modeOf = async (rel) =>
          (await stat(join(installRoot, rel))).mode & 0o777
        expect(await modeOf("bin/maxrouter.mjs")).toBe(0o755)
        expect(await modeOf("bin/new-tool.mjs")).toBe(0o755)
        expect(await modeOf("extension/new-data.txt")).toBe(0o644)
        // The tar parser itself carries the archive mode.
        const parsed = parseTarGz(tarGz([
          tarEntry("package/bin/x.mjs", "x", "0000755"),
          tarEntry("package/a.txt", "a", "0000644")]))
        expect(parsed.map((file) => file.mode)).toEqual([0o755, 0o644])
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("M5 stale extension manifest is repaired", () => {
  test("check offers the release and apply fixes the manifest",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(installedFiles("0.7"))
      try {
        // Package current, extension manifest stale (partial copy).
        const manifest = JSON.parse(await readFile(
          join(installRoot, "extension/manifest.json"), "utf8"))
        manifest.version = "0.6"
        await writeFile(join(installRoot, "extension/manifest.json"),
          JSON.stringify(manifest))
        const tarball = tarGz(Object.entries(packageFiles("0.7"))
          .map(([name, body]) => tarEntry(name, body)))
        const deps = { installRoot, stateDir,
          fetchImpl: fakeFetch("0.7", tarball, sbomFor("0.7")) }
        const check = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "upd-stale001",
            force: true }, deps)
        expect(check).toMatchObject({ ok: true,
          state: "update-available", currentVersion: "0.6",
          latestVersion: "0.7" })
        const applied = await handleSelfUpdateRequest(
          { type: "self-update-apply", requestId: "upd-stale002" },
          deps)
        expect(applied).toMatchObject({ ok: true, state: "updated",
          fromVersion: "0.6", toVersion: "0.7" })
        expect(JSON.parse(await readFile(
          join(installRoot, "extension/manifest.json"), "utf8"))
          .version).toBe("0.7")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("M6 update lock", () => {
  test("heartbeat refreshes mtime; concurrent holder refused",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maxrouter-lock-"))
      const stateDir = join(root, "updates")
      try {
        await withUpdateLock(stateDir, async () => {
          const lockPath = join(stateDir, "update.lock")
          const old = new Date(Date.now() - 60_000)
          await utimes(lockPath, old, old)
          await sleep(120)
          // Heartbeat (20ms) refreshed the backdated mtime, so a
          // slow-but-live apply never looks stale, and a second
          // holder is refused while the first is alive.
          expect(Date.now() - (await stat(lockPath)).mtimeMs)
            .toBeLessThan(1000)
          await expect(withUpdateLock(stateDir, async () => {},
            { staleMs: 1000, heartbeatMs: 20 }))
            .rejects.toThrow("SELF_UPDATE_IN_PROGRESS")
        }, { staleMs: 1000, heartbeatMs: 20 })
        await expect(lstat(join(stateDir, "update.lock")))
          .rejects.toThrow()
      } finally { await rm(root, { recursive: true, force: true }) }
    })
  test("release never deletes another owner's lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-lock-"))
    const stateDir = join(root, "updates")
    try {
      await withUpdateLock(stateDir, async () => {
        // Simulate reclaim by another host while we were suspended.
        await writeFile(join(stateDir, "update.lock"),
          "99999:other-owner-token\n")
      })
      expect(await readFile(join(stateDir, "update.lock"), "utf8"))
        .toContain("other-owner-token")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("stale reclaim race: exactly one of two applies runs",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maxrouter-lock-"))
      const stateDir = join(root, "updates")
      try {
        await mkdir(stateDir, { recursive: true })
        await writeFile(join(stateDir, "update.lock"), "1:dead\n")
        const old = new Date(Date.now() - 60_000)
        await utimes(join(stateDir, "update.lock"), old, old)
        let running = 0, maxRunning = 0
        const run = () => withUpdateLock(stateDir, async () => {
          running++; maxRunning = Math.max(maxRunning, running)
          await sleep(80)
          running--
          return "done"
        }, { staleMs: 1000, heartbeatMs: 20 })
        const results = await Promise.allSettled([run(), run()])
        expect(maxRunning).toBe(1)
        expect(results.filter((r) => r.status === "fulfilled"))
          .toHaveLength(1)
        expect(results.filter((r) => r.status === "rejected"
          && r.reason.message === "SELF_UPDATE_IN_PROGRESS"))
          .toHaveLength(1)
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("M7 recorded removals cannot delete foreign files", () => {
  test("node_modules/.git/user files survive; shipped removal works",
    async () => {
      const { root, installRoot, stateDir } = await makeInstall(
        installedFiles("0.6", {
          "package/node_modules/pkg/index.js": "dep\n",
          "package/.git/config": "git\n",
          "package/notes.txt": "user notes\n",
          "package/extension/old-only.js": "old\n"
        }))
      try {
        await mkdir(stateDir, { recursive: true })
        await writeFile(join(stateDir, "installed-files.json"),
          JSON.stringify({ version: "0.6", files: [
            ...Object.keys(installedFiles("0.6")),
            "node_modules/pkg/index.js", ".git/config",
            "notes.txt", "extension/old-only.js",
            "../outside.txt", "extension/../../outside.txt"
          ] }))
        await applyExtractedUpdate({ installRoot, stateDir,
          files: asFiles(packageFiles("0.7")),
          fromVersion: "0.6", toVersion: "0.7" })
        for (const rel of ["node_modules/pkg/index.js",
          ".git/config", "notes.txt"])
          expect(await readFile(join(installRoot, rel), "utf8"))
            .toBeTruthy()
        await expect(lstat(join(installRoot,
          "extension/old-only.js"))).rejects.toThrow()
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("self-update validation lows", () => {
  test("SBOM must parse and bind to the release", () => {
    expect(validateSbom(sbomFor("0.7"), "0.7")).toBe(true)
    for (const bad of [Buffer.from("{}"), Buffer.from("not json"),
      sbomFor("0.6"),
      Buffer.from(JSON.stringify({ bomFormat: "CycloneDX",
        specVersion: "1.5", metadata: { component: {
          version: "0.7.0", purl: "pkg:npm/evil@0.7.0" } } }))])
      expect(() => validateSbom(bad, "0.7"))
        .toThrow("SELF_UPDATE_SBOM_INVALID")
  })
  test("required files include content/popup/update/bins", async () => {
    const { root, installRoot, stateDir } =
      await makeInstall(installedFiles("0.6"))
    try {
      for (const missing of ["package/extension/content.js",
        "package/extension/popup.html",
        "package/extension/popup.js",
        "package/extension/update.js",
        "package/bin/maxrouter.mjs",
        "package/bin/maxrouter-mcp.mjs"]) {
        const raw = packageFiles("0.7")
        delete raw[missing]
        await expect(applyExtractedUpdate({ installRoot, stateDir,
          files: asFiles(raw), fromVersion: "0.6", toVersion: "0.7" }))
          .rejects.toThrow("SELF_UPDATE_PACKAGE_INVALID")
      }
      expect(await readFile(join(installRoot,
        "extension/background.js"), "utf8")).toContain("0.6")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("inconsistent check cache is refetched, consistent served",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(installedFiles("0.6"))
      try {
        const tarball = Buffer.from("x")
        let calls = 0
        const counting = async (url) => {
          calls++
          return fakeFetch("0.7", tarball, sbomFor("0.7"))(url)
        }
        const deps = { installRoot, stateDir, fetchImpl: counting }
        await mkdir(stateDir, { recursive: true })
        // Corrupt cache: claims up-to-date beside a newer latest.
        await writeFile(join(stateDir, "last-check.json"),
          JSON.stringify({ state: "up-to-date",
            currentVersion: "0.6", latestVersion: "0.7",
            at: Date.now() }))
        const first = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "upd-cache101" },
          deps)
        expect(first.state).toBe("update-available")
        expect(calls).toBe(1)
        const second = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "upd-cache102" },
          deps)
        expect(second.state).toBe("update-available")
        expect(calls).toBe(1)
      } finally { await rm(root, { recursive: true, force: true }) }
    })
  test("same-size corrupted tarball is a digest mismatch", async () => {
    const { root, installRoot, stateDir } =
      await makeInstall(installedFiles("0.6"))
    try {
      const tarball = tarGz(Object.entries(packageFiles("0.7"))
        .map(([name, body]) => tarEntry(name, body)))
      const corrupted = Buffer.from(tarball)
      corrupted[corrupted.length - 20] ^= 0xff
      const reply = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "upd-digest02" },
        { installRoot, stateDir,
          fetchImpl: fakeFetch("0.7", tarball, sbomFor("0.7"),
            corrupted) })
      expect(reply).toMatchObject({ ok: false,
        error: "SELF_UPDATE_DIGEST_MISMATCH" })
      expect(await readFile(join(installRoot,
        "extension/background.js"), "utf8")).toContain("0.6")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("M2 client version is sent on the wire command", () => {
  test("annotated command is MAC'd exactly as sent", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-m2-"))
    const token = "a".repeat(64)
    await writeFile(join(root, "existing-browser.token"),
      `${token}\n`, { mode: 0o600 })
    let wireCommand = null
    const server = createServer((socket) => {
      socket.setEncoding("utf8")
      let text = ""
      socket.on("data", (chunk) => {
        text += chunk
        const lines = text.split("\n").filter(Boolean)
        if (lines.length === 1) {
          const hello = JSON.parse(lines[0])
          socket.write(`${JSON.stringify({ proof: createHmac(
            "sha256", token).update(`server:${hello.nonce}`)
            .digest("hex") })}\n`)
        } else if (lines.length === 2) {
          const hello = JSON.parse(lines[0])
          const body = JSON.parse(lines[1])
          wireCommand = body.command
          expect(body.mac).toBe(createHmac("sha256", token)
            .update(`client:${hello.nonce}:`
              + JSON.stringify(body.command)).digest("hex"))
          socket.end(`${JSON.stringify({ requestId: "request-m2-1",
            ok: true, state: "ready",
            extensionId: EXISTING_BROWSER_EXTENSION_ID,
            extensionVersion: buildInfo().version,
            hostVersion: buildInfo().version })}\n`)
        }
      })
    })
    const ipcPath = join(root, "bridge.sock")
    await new Promise((resolve) => server.listen(ipcPath, resolve))
    try {
      const response = await sendExistingBrowserCommand(
        { type: "ping", requestId: "request-m2-1" },
        { paths: { tokenFile: join(root, "existing-browser.token"),
            ipcPath } })
      expect(response.ok).toBe(true)
      expect(wireCommand.clientVersion).toBe(buildInfo().version)
      expect(wireCommand.clientVersion).toMatch(/^\d+\.\d+$/)
    } finally {
      server.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})

const backgroundJs = await readFile(
  new URL("../../extension/background.js", import.meta.url), "utf8")
function loadBackground({ onOp } = {}) {
  const tabs = []
  const replies = []
  const opMessages = []
  const nativeSent = []
  const runtimeHandlers = []
  const badgeCalls = []
  let nativeHandler = null
  const port = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(fn) { nativeHandler = fn } },
    postMessage(value) { nativeSent.push(value) }
  }
  const chrome = {
    runtime: {
      id: "a".repeat(32),
      connectNative: () => port,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { runtimeHandlers.push(fn) } },
      getManifest: () => ({ version: "0.8" }),
      getURL: (path) => `chrome-extension://${"a".repeat(32)}/${path}`,
      reload() {}
    },
    action: {
      setBadgeText: async (value) => {
        badgeCalls.push(value)
        throw new Error("no action surface")
      },
      setTitle: async () => { throw new Error("no action surface") },
      setBadgeBackgroundColor: async () => {
        throw new Error("no action surface")
      }
    },
    tabs: {
      query: async () => [...tabs],
      create: async ({ url }) => {
        const tab = { id: tabs.length + 1, windowId: 1, url,
          status: "complete", active: true,
          lastAccessed: Date.now() }
        tabs.push(tab)
        return tab
      },
      update: async () => {},
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (_id, message) => {
        if (message.type === "maxrouter-state")
          return { state: "ready", extensionVersion: "0.8" }
        opMessages.push(message)
        return onOp(message)
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {}
    }
  }
  vm.runInNewContext(backgroundJs,
    { chrome, console, setTimeout, clearTimeout })
  async function waitReply(requestId) {
    const deadline = Date.now() + 8000
    for (;;) {
      const reply = replies.find(
        (entry) => entry.requestId === requestId)
      if (reply) return reply
      if (Date.now() >= deadline)
        throw new Error(`no reply for ${requestId}`)
      await sleep(10)
    }
  }
  return {
    // Host -> worker native command; replies land on the port.
    hostSend(message) {
      const before = nativeSent.length
      nativeHandler(message)
      const poll = setInterval(() => {
        for (const sent of nativeSent.slice(before))
          if (sent.requestId && !replies.includes(sent))
            replies.push(sent)
      }, 5)
      poll.unref?.()
    },
    runtimeSend(message, sender) {
      return new Promise((resolve) => {
        for (const handler of runtimeHandlers)
          handler(message, sender, resolve)
        setTimeout(() => resolve(undefined), 300)
      })
    },
    waitReply, opMessages, nativeSent, badgeCalls,
    popupSender: { id: "a".repeat(32),
      url: `chrome-extension://${"a".repeat(32)}/popup.html` },
    contentSender: { id: "a".repeat(32), url: "https://duck.ai/",
      tab: { id: 1 } }
  }
}
const chat = (requestId, prompt, timeoutMs = 10000) => ({
  type: "chat-turn", requestId, siteId: "duckai",
  model: { label: "M", value: "m" }, prompt, timeoutMs })

describe("extension lows (background worker)", () => {
  test("update messages require the popup sender", async () => {
    const bg = loadBackground({
      onOp: async () => ({ ok: true, text: "OK", dispatched: true }) })
    await bg.runtimeSend({ type: "maxrouter-update-apply" },
      bg.contentSender)
    expect(bg.nativeSent.filter(
      (sent) => sent.type === "self-update-apply")).toHaveLength(0)
    const pending = bg.runtimeSend(
      { type: "maxrouter-update-check" }, bg.popupSender)
    await sleep(30)
    expect(bg.nativeSent.filter(
      (sent) => sent.type === "self-update-check")).toHaveLength(1)
    void pending
  })
  test("timeoutMs:1000 op is dispatched, not dropped", async () => {
    const bg = loadBackground({
      onOp: async () => ({ ok: true, text: "OK", dispatched: true }) })
    bg.hostSend(chat("req-min-1000", "hello", 1000))
    const reply = await bg.waitReply("req-min-1000")
    expect(reply.ok).toBe(true)
    expect(bg.opMessages).toHaveLength(1)
  })
  test("dedupe binds the command, not requestId alone", async () => {
    let calls = 0
    const bg = loadBackground({ onOp: async () => {
      calls++
      await sleep(250)
      return { ok: true, text: "FIRST", dispatched: true }
    } })
    bg.hostSend(chat("req-dedupe-1", "prompt one"))
    await sleep(30)
    // Same requestId, different prompt: must not join or dispatch.
    bg.hostSend(chat("req-dedupe-1", "prompt two"))
    // The refusal lands first; wait for the original turn's reply.
    await sleep(400)
    const okReplies = bg.nativeSent.filter(
      (sent) => sent.requestId === "req-dedupe-1" && sent.ok === true)
    expect(okReplies).toHaveLength(1)
    expect(okReplies[0].text).toBe("FIRST")
    expect(calls).toBe(1)
    expect(bg.opMessages).toHaveLength(1)
    // The mismatched twin got its own precise refusal. Cycle 34
    // (f61be104): a mismatched twin of a running/settled chat is
    // dispatch-unknown/do-not-resend, never dispatched:false.
    await sleep(50)
    const refusals = bg.nativeSent.filter(
      (sent) => sent.requestId === "req-dedupe-1" && sent.ok === false)
    expect(refusals).toHaveLength(1)
    expect(refusals[0].error).toBe("BROWSER_TURN_UNCERTAIN")
    expect(refusals[0].dispatched).toBe(true)
    expect(refusals[0].errorStage).toBe("op-in-flight")
  })
  test("badge promise rejections are swallowed", async () => {
    const bg = loadBackground({
      onOp: async () => ({ ok: true, text: "OK", dispatched: true }) })
    let unhandled = 0
    const onUnhandled = () => { unhandled++ }
    process.on("unhandledRejection", onUnhandled)
    try {
      const pending = bg.runtimeSend(
        { type: "maxrouter-update-check" }, bg.popupSender)
      await sleep(30)
      const request = bg.nativeSent.find(
        (sent) => sent.type === "self-update-check")
      // Host reply arrives on the native port handler.
      bg.hostSend({ requestId: request.requestId, ok: true,
        state: "update-available", currentVersion: "0.7",
        latestVersion: "0.8" })
      expect(await pending).toMatchObject({ ok: true })
      await sleep(50)
      expect(bg.badgeCalls.length).toBeGreaterThan(0)
      expect(unhandled).toBe(0)
    } finally { process.off("unhandledRejection", onUnhandled) }
  })
})

describe("popup skew and invented defaults", () => {
  test("content version skew is visible to the popup", async () => {
    const popupJs = await readFile(
      new URL("../../extension/popup.js", import.meta.url), "utf8")
    const sandbox = { console }
    vm.runInNewContext(popupJs, sandbox)
    const popup = sandbox.MaxRouterPopup
    const status = { extensionVersion: "0.8",
      bridge: { hostVersion: "0.8", clientVersion: "0.8" },
      sites: [{ siteId: "duckai", state: "ready",
        contentExtensionVersion: "0.7" }] }
    expect(popup.contentVersionSkew(status))
      .toEqual([{ siteId: "duckai", version: "0.7" }])
    expect(popup.versionSkew(status)).toBe(true)
    expect(popup.versionSkew({ ...status,
      sites: [{ siteId: "duckai", contentExtensionVersion: "0.8" }] }))
      .toBe(false)
    const updateJs = await readFile(
      new URL("../../extension/update.js", import.meta.url), "utf8")
    expect(updateJs).not.toContain('getElementById("maxrouter-version")')
  })
  test("projection invents no outcome/operation/count/recording",
    () => {
      const status = projectPopupStatus({
        summary: { totals: { events: "x" }, latestFailures: [] },
        events: [{ timestamp: "2026-12-23T00:00:00.000Z" }],
        hostVersion: "0.8", clientVersion: "0.8" })
      expect(status.monitor.lastError).toBeNull()
      expect(status.monitor.recent[0].outcome).toBeNull()
      expect(status.monitor.recent[0].operation).toBeNull()
      expect(status.monitor.totals.events).toBeNull()
      expect(status.recordingEnabled).toBeNull()
    })
  test("last error survives beyond the events window", () => {
    const failure = {
      timestamp: "2026-12-20T00:00:00.000Z", site: "arena",
      operation: "discovery", stage: "bridge-discover-models",
      outcome: "failed", durationMs: 5,
      error: { code: "EXISTING_BROWSER_TIMEOUT" },
      retry: { dispatched: false }, detail: {} }
    const successes = Array.from({ length: 300 }, (_, index) => ({
      timestamp: new Date(Date.UTC(2026, 11, 21) + index * 1000)
        .toISOString(),
      site: "duckai", operation: "chat", stage: "chat-turn",
      outcome: "succeeded", durationMs: 1, detail: {} }))
    const status = projectPopupStatus({
      summary: { totals: { events: 301, failures: 1, successes: 300 },
        latestFailures: [failure] },
      events: successes, hostVersion: "0.8", clientVersion: "0.8",
      recordingEnabled: true })
    expect(status.monitor.lastError).toMatchObject({
      errorCode: "EXISTING_BROWSER_TIMEOUT", site: "arena" })
  })
})

describe("native-host pending/slow-loris bounds", () => {
  test("windows pipe path is the token-bound name the host claims",
    async () => {
      const { existingBrowserIpcPath, existingBrowserPaths } =
        await import("../../src/browser/existing-browser.mjs")
      const env = { MAXROUTER_CONFIG_DIR: "/cfg",
        MAXROUTER_BROWSER_DIR: "/data" }
      const token = "b".repeat(64)
      const base = existingBrowserPaths({ platform: "win32", env })
      // The host listens on the token-hash-suffixed pipe name,
      // never the bare base name: a client (or test) resolving
      // paths without the token connects to a pipe nobody owns.
      expect(base.ipcPath)
        .toBe("\\\\.\\pipe\\maxrouter-existing-browser")
      expect(existingBrowserPaths({ platform: "win32", env, token })
        .ipcPath).toBe(existingBrowserIpcPath(base, token))
      expect(existingBrowserIpcPath(base, token))
        .not.toBe(base.ipcPath)
    })
  test("client disconnect drops its pending waiter promptly",
    async () => {
      const { spawn } = await import("node:child_process")
      const { createConnection } = await import("node:net")
      const { fileURLToPath } = await import("node:url")
      const { NativeMessageDecoder, existingBrowserPaths } =
        await import("../../src/browser/existing-browser.mjs")
      const root = await mkdtemp(join(tmpdir(), "maxrouter-host-b-"))
      const configDir = join(root, "config")
      const dataDir = join(root, "data")
      await mkdir(configDir, { recursive: true, mode: 0o700 })
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      const token = "b".repeat(64)
      await writeFile(join(configDir, "existing-browser.token"),
        `${token}\n`, { mode: 0o600 })
      const host = spawn(process.execPath,
        [fileURLToPath(new URL(
          "../../bin/maxrouter-native-host.mjs", import.meta.url))],
        { env: { ...process.env, MAXROUTER_CONFIG_DIR: configDir,
            MAXROUTER_BROWSER_DIR: dataDir },
          stdio: ["pipe", "pipe", "pipe"] })
      host.stdin.on("error", () => {})
      let hostStderr = ""
      host.stderr.on("data", (chunk) => { hostStderr += chunk })
      let hostExit = null
      const hostExited = new Promise((resolve) => {
        host.once("exit", (code, signal) => {
          hostExit = { code, signal }
          resolve(hostExit)
        })
      })
      const forwarded = []
      const decoder = new NativeMessageDecoder()
      host.stdout.on("data", (chunk) => {
        forwarded.push(...decoder.push(chunk))
      })
      // Token-bound endpoint: on Windows this is the hashed pipe
      // name the host actually claims; resolving without the
      // token yields the bare pipe name nobody listens on.
      const ipcPath = existingBrowserPaths({
        env: { MAXROUTER_CONFIG_DIR: configDir,
          MAXROUTER_BROWSER_DIR: dataDir }, token }).ipcPath
      const hostGone = () => new Error(
        `native host exited ${JSON.stringify(hostExit)} `
        + `before the disconnect scenario completed: ${hostStderr}`)
      const sendPing = async () => {
        const nonce = "c".repeat(64)
        const socket = createConnection(ipcPath)
        socket.setEncoding("utf8")
        let text = ""
        await new Promise((resolve, reject) => {
          let settled = false
          const fail = (error) => {
            if (!settled) { settled = true; reject(error) }
          }
          socket.on("connect", () => socket.write(
            `${JSON.stringify({
              hello: "maxrouter-existing-browser", nonce })}\n`))
          socket.on("data", (chunk) => {
            if (settled) return
            text += chunk
            if (!text.includes("\n")) return
            const command = { type: "ping",
              requestId: "request-pending-1",
              clientVersion: buildInfo().version }
            socket.write(`${JSON.stringify({ command,
              mac: createHmac("sha256", token)
                .update(`client:${nonce}:`
                  + JSON.stringify(command)).digest("hex") })}\n`)
            settled = true
            resolve()
          })
          socket.on("error", fail)
          // A socket that closes before the proof line must fail
          // this wait at once, not hang to the test timeout.
          socket.on("close", () => fail(new Error(
            "IPC socket closed before the host proof line")))
        })
        return socket
      }
      // Real-signal wait: the forwarded native message itself,
      // with a bounded deadline that fails precisely instead of
      // a fixed sleep that is too short on a slow Windows runner
      // and pure delay everywhere else.
      const waitForwarded = async (count) => {
        const deadline = Date.now() + 3_000
        while (forwarded.filter(
          (m) => m.requestId === "request-pending-1").length < count) {
          if (hostExit) throw hostGone()
          if (Date.now() > deadline)
            throw new Error(
              `only ${forwarded.length} command(s) forwarded, `
              + `wanted ${count}; host stderr: ${hostStderr}`)
          await sleep(10)
        }
      }
      try {
        // Wait for the host to claim the IPC endpoint by probing
        // a real connection. A named pipe has no filesystem path
        // to lstat: the old lstat loop never succeeded on
        // Windows and burned its full 100 x 50ms = the 5000ms
        // test timeout before the first client even connected.
        const probeDeadline = Date.now() + 3_000
        for (;;) {
          if (hostExit) throw hostGone()
          const ready = await new Promise((resolve) => {
            const probe = createConnection(ipcPath)
            probe.once("connect", () => {
              probe.destroy(); resolve(true)
            })
            probe.once("error", () => {
              probe.destroy(); resolve(false)
            })
          })
          if (ready) break
          if (Date.now() > probeDeadline)
            throw new Error(
              "native host IPC endpoint never became ready; "
              + `host stderr: ${hostStderr}`)
          await sleep(25)
        }
        const first = await sendPing()
        await waitForwarded(1)
        // Client vanishes before the extension replies: the
        // pending waiter (and its requestId) must be released
        // now, not at the command timeout minutes later, and
        // the disconnect must not kill the host.
        first.destroy()
        const second = await sendPing()
        await waitForwarded(2)
        expect(hostExit).toBeNull()
        second.destroy()
        // Slow-loris bound is an absolute deadline, not idle time.
        const source = await readFile(new URL(
          "../../bin/maxrouter-native-host.mjs", import.meta.url),
          "utf8")
        expect(source).toContain("handshakeTimer")
        expect(source).not.toContain("socket.setTimeout(15_000")
      } finally {
        host.stdin.end()
        const graceful = await Promise.race([
          hostExited.then(() => true),
          sleep(2_000).then(() => false)])
        if (!graceful) {
          host.kill()
          await Promise.race([hostExited, sleep(2_000)])
        }
        await rm(root, { recursive: true, force: true })
      }
      // One real native-host node process with 3s probe and
      // 3s forwarded-message deadlines whose sum already
      // exceeds the 5s test default; measured 890ms at
      // load ~12. Assertions unchanged.
    }, 30000)
})
