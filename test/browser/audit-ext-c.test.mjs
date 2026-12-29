// Audit sub-lane C regressions: self-update transaction/case/
// Windows-name/rename-retry fixes and native-host failure
// distinction (coded stderr + status file + distinct exit codes,
// invalid popup requests always answered).
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { gzipSync } from "node:zlib"
import {
  lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  applyExtractedUpdate, parseTarGz, windowsUnsafeSegment
} from "../../src/browser/self-update.mjs"
import {
  EXISTING_BROWSER_EXTENSION_KEY, NativeMessageDecoder,
  encodeNativeMessage, nativeHostFailure, readNativeHostStatus,
  sendExistingBrowserCommand, writeNativeHostStatus
} from "../../src/browser/existing-browser.mjs"
import { popupRequestRejection }
  from "../../src/browser/extension-popup.mjs"

function tarEntry(name, data) {
  const body = Buffer.from(data ?? "")
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write("0000644\0", 100, 8, "ascii")
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`,
    124, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write("0", 156, 1, "ascii")
  header.write("ustar\0", 257, 6, "ascii")
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii")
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
      key: EXISTING_BROWSER_EXTENSION_KEY
    }),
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
const asFiles = (raw) => Object.entries(raw)
  .map(([path, body]) => ({ path, data: Buffer.from(body) }))
async function makeInstall(extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-audit-ext-c-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  const installed = Object.fromEntries(
    Object.entries(packageFiles("0.6", extra))
      .map(([rel, body]) => [rel.replace(/^package\//, ""), body]))
  for (const [rel, body] of Object.entries(installed)) {
    await mkdir(dirname(join(installRoot, rel)), { recursive: true })
    await writeFile(join(installRoot, rel), body)
  }
  return { root, installRoot, stateDir, installed }
}

describe("audit C: archive Windows-unsafe names refuse", () => {
  test("reserved, trailing dot/space and ADS colon segments refuse", () => {
    for (const name of [
      "package/extension/CON.txt", "package/NUL", "package/aux.json",
      "package/extension/com1.js", "package/extension/LPT9",
      "package/extension/prn.txt", "package/extension/file.txt.",
      "package/extension/file.txt ", "package/extension/dir /file.js",
      "package/extension/file.txt:hidden", "package/extension/a:b.js"
    ])
      expect(() => parseTarGz(tarGz([tarEntry(name, "x")])))
        .toThrow("SELF_UPDATE_ARCHIVE_INVALID")
    // Near-miss names that Windows accepts stay installable.
    for (const name of ["package/extension/console.js",
      "package/extension/contact.txt", "package/extension/com10.js",
      "package/extension/file.txt.bak", "package/extension/nulled.js"])
      expect(parseTarGz(tarGz([tarEntry(name, "x")]))).toHaveLength(1)
    expect(windowsUnsafeSegment("CON")).toBe(true)
    expect(windowsUnsafeSegment("con .txt")).toBe(true)
    expect(windowsUnsafeSegment("background.js")).toBe(false)
  })
})

describe("audit C: state writes are part of the transaction", () => {
  test("last-update write failure rolls files and state back", async () => {
    const { root, installRoot, stateDir, installed } = await makeInstall()
    try {
      await mkdir(stateDir, { recursive: true })
      const priorState = `${JSON.stringify({ version: "0.6",
        files: Object.keys(installed) }, null, 2)}\n`
      await writeFile(join(stateDir, "installed-files.json"), priorState)
      // A directory where last-update.json belongs: the second
      // state rename refuses after installed-files.json succeeded.
      await mkdir(join(stateDir, "last-update.json"))
      const files = asFiles(packageFiles("0.7", {
        "package/extension/new-only.js": "// new\n"
      }))
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion: "0.6", toVersion: "0.7"
      })).rejects.toThrow("SELF_UPDATE_APPLY_FAILED")
      // Verdict matches reality: nothing applied, state restored
      // byte-for-byte, the added file is gone again.
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.6")
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version).toBe("0.6.0")
      await expect(lstat(join(installRoot, "extension/new-only.js")))
        .rejects.toThrow()
      expect(await readFile(join(stateDir, "installed-files.json"),
        "utf8")).toBe(priorState)
      expect((await lstat(join(stateDir, "last-update.json")))
        .isDirectory()).toBe(true)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("installed-files write failure creates no last-update", async () => {
    const { root, installRoot, stateDir } = await makeInstall()
    try {
      await mkdir(join(stateDir, "installed-files.json"),
        { recursive: true })
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files: asFiles(packageFiles("0.7")),
        fromVersion: "0.6", toVersion: "0.7"
      })).rejects.toThrow("SELF_UPDATE_APPLY_FAILED")
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.6")
      await expect(lstat(join(stateDir, "last-update.json")))
        .rejects.toThrow()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("audit C: Windows case-only rename is not a removal", () => {
  test("win32 folds case in the removal set; POSIX stays exact",
    async () => {
    // The win32 row runs on every host (folding is pure set logic).
    // The linux row needs a case-sensitive filesystem: on a real
    // Windows host Background.js and background.js are the SAME
    // NTFS file, so simulating POSIX exact-case removal there
    // deleted the file the apply step had just written and the
    // read-back failed ENOENT -- a test-host mismatch, not product
    // behaviour (in production the platform parameter is the host).
    const rows = [["win32", 0, true]]
    if (process.platform !== "win32") rows.push(["linux", 1, false])
    for (const [platform, removedCount, survives] of rows) {
      const { root, installRoot, stateDir, installed } =
        await makeInstall({ "package/extension/Background.js":
          "// old case spelling\n" })
      try {
        await mkdir(stateDir, { recursive: true })
        await writeFile(join(stateDir, "installed-files.json"),
          JSON.stringify({ version: "0.6",
            files: Object.keys(installed) }))
        const result = await applyExtractedUpdate({
          installRoot, stateDir, files: asFiles(packageFiles("0.7")),
          fromVersion: "0.6", toVersion: "0.7", platform
        })
        expect(result.filesRemoved).toBe(removedCount)
        expect(await readFile(
          join(installRoot, "extension/background.js"), "utf8"))
          .toContain("0.7")
        const oldCase = await lstat(
          join(installRoot, "extension/Background.js")).catch(() => null)
        expect(Boolean(oldCase)).toBe(survives)
      } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
})

describe("audit C: rename uses the Windows transient retry", () => {
  test("EPERM twice then success applies on win32", async () => {
    const { root, installRoot, stateDir } = await makeInstall()
    try {
      let calls = 0
      const renameImpl = async (from, to) => {
        calls++
        if (calls <= 2) {
          const error = new Error("held open"); error.code = "EPERM"
          throw error
        }
        return rename(from, to)
      }
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: asFiles(packageFiles("0.7")),
        fromVersion: "0.6", toVersion: "0.7",
        platform: "win32", renameImpl
      })
      expect(result.state).toBe("updated")
      expect(calls).toBeGreaterThanOrEqual(3)
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.7")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("no retry off Windows: first EPERM fails and rolls back",
    async () => {
    const { root, installRoot, stateDir } = await makeInstall()
    try {
      // Fail the first rename that lands in the install tree
      // (the apply rename). Earlier renames write the backup
      // marker/journal in the state directory (H63-8/H69-9);
      // failing those refuses before any install mutation with
      // a different exact verdict, which is not this test.
      let targetCalls = 0
      const renameImpl = async (from, to) => {
        if (to.endsWith(join("install", "package.json"))) {
          targetCalls++
          if (targetCalls === 1) {
            const error = new Error("held open"); error.code = "EPERM"
            throw error
          }
        }
        return rename(from, to)
      }
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files: asFiles(packageFiles("0.7")),
        fromVersion: "0.6", toVersion: "0.7",
        platform: "linux", renameImpl
      })).rejects.toThrow("SELF_UPDATE_APPLY_FAILED")
      // One failed apply rename + one rollback rename, no retries.
      expect(targetCalls).toBe(2)
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version).toBe("0.6.0")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("audit C: native-host failure classification and status", () => {
  test("token, claim and listen failures are distinct", () => {
    const notSetUp = nativeHostFailure("token",
      new Error("EXISTING_BROWSER_NOT_SET_UP: guidance with /paths"))
    const tokenInvalid = nativeHostFailure("token",
      new Error("EXISTING_BROWSER_UNAUTHORIZED: token detail"))
    const claim = nativeHostFailure("ipc-claim", null)
    const untrusted = nativeHostFailure("ipc-listen",
      new Error("EXISTING_BROWSER_IPC_UNTRUSTED"))
    const listenRaw = Object.assign(new Error("listen EACCES /secret/path"),
      { code: "EACCES" })
    const listen = nativeHostFailure("ipc-listen", listenRaw)
    expect([notSetUp.code, notSetUp.exitCode])
      .toEqual(["EXISTING_BROWSER_NOT_SET_UP", 2])
    expect([tokenInvalid.code, tokenInvalid.exitCode])
      .toEqual(["EXISTING_BROWSER_UNAUTHORIZED", 3])
    expect([claim.code, claim.exitCode])
      .toEqual(["EXISTING_BROWSER_IPC_OCCUPIED", 4])
    expect([untrusted.code, untrusted.exitCode])
      .toEqual(["EXISTING_BROWSER_IPC_UNTRUSTED", 5])
    expect([listen.code, listen.exitCode, listen.errno])
      .toEqual(["EXISTING_BROWSER_FAILED", 6, "EACCES"])
    const guidances = new Set([notSetUp, tokenInvalid, claim,
      untrusted, listen].map((failure) => failure.guidance))
    expect(guidances.size).toBe(5)
    for (const failure of [notSetUp, tokenInvalid, claim, listen])
      expect(failure.guidance).not.toContain("/secret")
  })
  test("status round-trips; stale/planted records are ignored",
    async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-audit-ext-c-"))
    const configDir = join(root, "config")
    try {
      const failure = nativeHostFailure("ipc-listen",
        Object.assign(new Error("x"), { code: "EACCES" }))
      expect(await writeNativeHostStatus(configDir,
        { state: "failed", failure, hostVersion: "0.8" })).toBe(true)
      const raw = await readFile(
        join(configDir, "native-host-status.json"), "utf8")
      expect(raw).not.toContain(root)
      const status = await readNativeHostStatus(configDir)
      expect(status).toMatchObject({ state: "failed",
        stage: "ipc-listen", code: "EXISTING_BROWSER_FAILED",
        exitCode: 6, errno: "EACCES" })
      expect(status.guidance).toContain("could not listen")
      // Stale record: ignored, never shown as current truth.
      expect(await readNativeHostStatus(configDir,
        { now: Date.now() + 2 * 60 * 60_000 })).toBeNull()
      // Planted record with foreign guidance / wrong exit code.
      await writeFile(join(configDir, "native-host-status.json"),
        JSON.stringify({ schema: "maxrouter-native-host-status-v1",
          state: "failed", stage: "token",
          code: "EXISTING_BROWSER_UNAUTHORIZED", exitCode: 99,
          guidance: "run evil command", at: new Date().toISOString() }))
      expect(await readNativeHostStatus(configDir)).toBeNull()
      // Claim-lost recording is suppressed by contract.
      const other = join(root, "other")
      expect(await writeNativeHostStatus(other, { state: "failed",
        failure: nativeHostFailure("ipc-claim", null),
        record: false })).toBe(false)
      await expect(lstat(join(other, "native-host-status.json")))
        .rejects.toThrow()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("client guidance names the recorded host failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-audit-ext-c-"))
    const configDir = join(root, "config")
    const dataDir = join(root, "data")
    try {
      await mkdir(configDir, { recursive: true, mode: 0o700 })
      await mkdir(dataDir, { recursive: true, mode: 0o700 })
      const tokenFile = join(configDir, "existing-browser.token")
      await writeFile(tokenFile, `${"a".repeat(64)}\n`, { mode: 0o600 })
      await writeNativeHostStatus(configDir, { state: "failed",
        failure: nativeHostFailure("ipc-listen",
          Object.assign(new Error("x"), { code: "EACCES" })),
        hostVersion: "0.8" })
      await expect(sendExistingBrowserCommand(
        { type: "ping", requestId: "request-audit-c1" },
        { paths: { configDir, dataDir, tokenFile,
            ipcPath: join(dataDir, "absent.sock") } }))
        .rejects.toThrow(/EXISTING_BROWSER_FAILED: .*stage ipc-listen.*EACCES/)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("audit C: popup rejection is precise", () => {
  test("field and echoed requestId follow the closed shape", () => {
    expect(popupRequestRejection({ type: "popup-status",
      requestId: "popup-12345678", extra: 1 }))
      .toEqual({ requestId: "popup-12345678", field: "unknown-field",
        commandType: "popup-status",
        error: "EXISTING_BROWSER_POPUP_REQUEST_INVALID" })
    expect(popupRequestRejection({ type: "popup-export",
      requestId: "bad id with spaces" }).field).toBe("requestId")
    expect(popupRequestRejection({ type: "popup-export",
      requestId: "bad id with spaces" }).requestId).toBe("invalid")
    expect(popupRequestRejection(null).field).toBe("type")
  })
})

const hostScript = fileURLToPath(
  new URL("../../bin/maxrouter-native-host.mjs", import.meta.url))
async function spawnHost({ tokenBody = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-audit-ext-c-"))
  const configDir = join(root, "config")
  const dataDir = join(root, "data")
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  if (tokenBody !== null)
    await writeFile(join(configDir, "existing-browser.token"),
      tokenBody, { mode: 0o600 })
  const env = { ...process.env, MAXROUTER_CONFIG_DIR: configDir,
    MAXROUTER_BROWSER_DIR: dataDir }
  const start = () => {
    const child = spawn("node", [hostScript],
      { env, stdio: ["pipe", "pipe", "pipe"] })
    let stderr = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => { stderr += chunk })
    const exited = new Promise((resolve) =>
      child.on("exit", (code) => resolve(code)))
    return { child, exited, stderr: () => stderr }
  }
  return { root, configDir, dataDir, start }
}

describe("audit C: native host process verdicts", () => {
  test("missing token: exit 2, coded stderr and status file",
    async () => {
    const { root, configDir, start } = await spawnHost()
    try {
      const host = start()
      expect(await host.exited).toBe(2)
      expect(host.stderr()).toContain(
        "EXISTING_BROWSER_NOT_SET_UP stage=token")
      expect(host.stderr()).not.toContain(configDir)
      const status = JSON.parse(await readFile(
        join(configDir, "native-host-status.json"), "utf8"))
      expect(status).toMatchObject({ state: "failed", stage: "token",
        code: "EXISTING_BROWSER_NOT_SET_UP", exitCode: 2 })
    } finally { await rm(root, { recursive: true, force: true }) }
    // One real native-host node process: measured 712ms at
    // load ~11; single-spawn precedent is 30000
    // (validate-sbom), lane load ~20-27 exceeds 5s default.
  }, 30000)
  test("invalid token: exit 3, token value never echoed", async () => {
    const { root, configDir, start } =
      await spawnHost({ tokenBody: "planted-token-value\n" })
    try {
      const host = start()
      expect(await host.exited).toBe(3)
      expect(host.stderr()).toContain(
        "EXISTING_BROWSER_UNAUTHORIZED stage=token")
      expect(host.stderr()).not.toContain("planted-token-value")
      const status = await readFile(
        join(configDir, "native-host-status.json"), "utf8")
      expect(status).not.toContain("planted-token-value")
      expect(JSON.parse(status).exitCode).toBe(3)
    } finally { await rm(root, { recursive: true, force: true }) }
    // One real native-host node process: measured 1031ms at
    // load ~11; see the missing-token budget note above.
  }, 30000)
  test("claim lost: exit 4, serving status kept; popup invalid answered",
    async () => {
    const { root, configDir, start } =
      await spawnHost({ tokenBody: `${"b".repeat(64)}\n` })
    const first = start()
    try {
      // Wait until the first host records itself serving.
      let serving = null
      for (let i = 0; i < 100 && !serving; i++) {
        serving = await readNativeHostStatus(configDir)
          .then((status) => status?.state === "serving" ? status : null)
        if (!serving)
          await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(serving?.state).toBe("serving")
      const second = start()
      expect(await second.exited).toBe(4)
      expect(second.stderr()).toContain(
        "EXISTING_BROWSER_IPC_OCCUPIED stage=ipc-claim")
      expect((await readNativeHostStatus(configDir))?.state)
        .toBe("serving")
      // Invalid popup requests get a precise reply, not silence.
      const replies = new Promise((resolve, reject) => {
        const decoder = new NativeMessageDecoder()
        const got = []
        const timer = setTimeout(
          () => reject(new Error("popup reply timeout")), 10_000)
        first.child.stdout.on("data", (chunk) => {
          got.push(...decoder.push(chunk))
          if (got.length >= 2) { clearTimeout(timer); resolve(got) }
        })
      })
      first.child.stdin.write(encodeNativeMessage(
        { type: "popup-status", requestId: "popup-12345678",
          extra: true }))
      first.child.stdin.write(encodeNativeMessage(
        { type: "popup-export", requestId: "bad" }))
      // Precision fields ride with the refusal (cycle 30): exact
      // inner stage + rejected field, never a bare code.
      expect(await replies).toEqual([
        { type: "popup-result", requestId: "popup-12345678",
          ok: false, error: "EXISTING_BROWSER_POPUP_REQUEST_INVALID",
          errorStage: "request-shape", field: "unknown-field" },
        { type: "popup-result", requestId: "invalid",
          ok: false, error: "EXISTING_BROWSER_POPUP_REQUEST_INVALID",
          errorStage: "request-shape", field: "requestId" }
      ])
    } finally {
      first.child.stdin.end()
      first.child.kill()
      await rm(root, { recursive: true, force: true })
    }
    // Two real native-host node processes plus a 10s popup
    // reply timer already past the 5s test default; measured
    // 1259ms at load ~11. Assertions unchanged.
  }, 30000)
})
