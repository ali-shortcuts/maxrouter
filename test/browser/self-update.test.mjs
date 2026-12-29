import { describe, expect, test } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import {
  lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  applyExtractedUpdate, compareDisplayVersions, handleSelfUpdateRequest,
  parseDisplayVersion, parseLatestRelease, parseReleaseTag, parseTarGz,
  validateSelfUpdateRequest, verifyAssetDigest
} from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY, NativeMessageDecoder,
  encodeNativeMessage }
  from "../../src/browser/existing-browser.mjs"
import { spawn } from "node:child_process"

const sha256 = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

// Minimal ustar writer so archive tests need no fixture files.
function tarEntry(name, data, typeflag = "0") {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data ?? "")
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write("0000644\0", 100, 8, "ascii")
  header.write("0000000\0", 108, 8, "ascii")
  header.write("0000000\0", 116, 8, "ascii")
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`,
    124, 12, "ascii")
  header.write("00000000000\0", 136, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write(typeflag, 156, 1, "ascii")
  header.write("ustar\0", 257, 6, "ascii")
  header.write("00", 263, 2, "ascii")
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
      manifest_version: 3, name: "MaxRouter Existing Browser",
      version, key: EXISTING_BROWSER_EXTENSION_KEY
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
// Fake fetch serving exactly the pinned GitHub URLs; anything else 404s.
function fakeFetch(version, tarball, sbom) {
  return async (url) => {
    const text = String(url)
    if (text === "https://api.github.com/repos/ali-shortcuts/maxrouter/releases/latest")
      return new Response(JSON.stringify(releaseJson(version, tarball, sbom)),
        { status: 200, headers: { "content-type": "application/json" } })
    if (text.endsWith(`/v${version}/maxrouter-${version}.tgz`))
      return new Response(tarball, { status: 200 })
    if (text.endsWith(`/v${version}/sbom.cyclonedx.json`))
      return new Response(sbom, { status: 200 })
    return new Response("nope", { status: 404 })
  }
}
async function makeInstall(version, files) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-self-update-"))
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

describe("self-update version logic", () => {
  test("two-number versions parse and compare; downgrade is newer=false", () => {
    expect(parseDisplayVersion("0.6")).toEqual({ major: 0, minor: 6 })
    expect(parseDisplayVersion("0.6.0")).toEqual({ major: 0, minor: 6 })
    expect(parseDisplayVersion("v0.6")).toBeNull()
    expect(parseDisplayVersion("0.6.1.2")).toBeNull()
    expect(parseDisplayVersion("unknown")).toBeNull()
    expect(parseReleaseTag("v0.7")).toBe("0.7")
    expect(parseReleaseTag("0.7")).toBeNull()
    expect(parseReleaseTag("v0.7.0")).toBeNull()
    expect(parseReleaseTag("v0.7-beta")).toBeNull()
    expect(compareDisplayVersions("0.7", "0.6")).toBe(1)
    expect(compareDisplayVersions("0.6", "0.7")).toBe(-1)
    expect(compareDisplayVersions("1.0", "0.9")).toBe(1)
    expect(compareDisplayVersions("0.6", "0.6")).toBe(0)
    expect(compareDisplayVersions("x", "0.6")).toBeNull()
  })
  test("release parsing pins repo, asset names, URLs and digests", () => {
    const tarball = Buffer.from("tarball-bytes")
    const sbom = Buffer.from("{}")
    const parsed = parseLatestRelease(releaseJson("0.7", tarball, sbom), "0.6")
    expect(parsed.state).toBe("update-available")
    expect(parsed.latestVersion).toBe("0.7")
    expect(parseLatestRelease(releaseJson("0.6", tarball, sbom), "0.6").state)
      .toBe("up-to-date")
    expect(parseLatestRelease(releaseJson("0.5", tarball, sbom), "0.6").state)
      .toBe("ahead-of-release")
    const evil = releaseJson("0.7", tarball, sbom)
    evil.assets[0].browser_download_url =
      "https://evil.example/maxrouter-0.7.tgz"
    expect(() => parseLatestRelease(evil, "0.6"))
      .toThrow("SELF_UPDATE_RELEASE_INVALID")
    const noDigest = releaseJson("0.7", tarball, sbom)
    delete noDigest.assets[0].digest
    expect(() => parseLatestRelease(noDigest, "0.6"))
      .toThrow("SELF_UPDATE_DIGEST_UNAVAILABLE")
    const prerelease = releaseJson("0.7", tarball, sbom)
    prerelease.prerelease = true
    expect(() => parseLatestRelease(prerelease, "0.6"))
      .toThrow("SELF_UPDATE_RELEASE_INVALID")
    const wrongName = releaseJson("0.7", tarball, sbom)
    wrongName.assets[0].name = "maxrouter-0.8.tgz"
    expect(() => parseLatestRelease(wrongName, "0.6"))
      .toThrow("SELF_UPDATE_RELEASE_INVALID")
  })
  test("digest verification is exact sha256", () => {
    const bytes = Buffer.from("hello")
    expect(verifyAssetDigest(bytes, sha256(bytes))).toBe(true)
    expect(verifyAssetDigest(bytes, sha256(Buffer.from("other")))).toBe(false)
    expect(verifyAssetDigest(bytes, "sha256:xyz")).toBe(false)
    expect(verifyAssetDigest(bytes, undefined)).toBe(false)
  })
  test("request shape is closed: no URL or command can ride along", () => {
    expect(validateSelfUpdateRequest(
      { type: "self-update-check", requestId: "upd-12345678" }))
      .toEqual({ type: "self-update-check", requestId: "upd-12345678" })
    expect(validateSelfUpdateRequest(
      { type: "self-update-apply", requestId: "upd-12345678",
        url: "https://evil.example/x.tgz" })).toBeNull()
    expect(validateSelfUpdateRequest(
      { type: "self-update-apply", requestId: "upd-12345678",
        version: "0.1" })).toBeNull()
    expect(validateSelfUpdateRequest(
      { type: "eval", requestId: "upd-12345678" })).toBeNull()
    expect(validateSelfUpdateRequest(null)).toBeNull()
  })
})

describe("self-update archive safety", () => {
  test("valid package tarball parses to bounded regular files", () => {
    const files = parseTarGz(tarGz(Object.entries(packageFiles("0.7"))
      .map(([name, body]) => tarEntry(name, body))))
    expect(files.map((file) => file.path).sort()).toEqual(
      Object.keys(packageFiles("0.7")).sort())
  })
  test("traversal, absolute, symlink, hardlink and duplicates refuse", () => {
    const bad = [
      [tarEntry("package/../evil.txt", "x")],
      [tarEntry("package/sub/../../evil.txt", "x")],
      [tarEntry("/etc/passwd", "x")],
      [tarEntry("package/link", "", "2")],
      [tarEntry("package/hard", "", "1")],
      [tarEntry("package/a.txt", "x"), tarEntry("package/a.txt", "y")],
      [tarEntry("other/a.txt", "x")],
      [tarEntry("package\\evil.txt", "x")],
      [tarEntry("package/.env", "SECRET=1")]
    ]
    for (const entries of bad)
      expect(() => parseTarGz(tarGz(entries)))
        .toThrow("SELF_UPDATE_ARCHIVE_INVALID")
  })
  test("corrupt gzip and bad header checksum refuse", () => {
    expect(() => parseTarGz(Buffer.from("not gzip")))
      .toThrow("SELF_UPDATE_ARCHIVE_INVALID")
    const entry = tarEntry("package/a.txt", "x")
    entry[10] = 0x5a
    expect(() => parseTarGz(tarGz([entry])))
      .toThrow("SELF_UPDATE_ARCHIVE_INVALID")
  })
})

describe("self-update apply", () => {
  test("handler check + apply replaces, adds, removes, backs up", async () => {
    const tarball = tarGz(Object.entries(packageFiles("0.7", {
      "package/extension/update.js": "// update ui 0.7\n"
    })).map(([name, body]) => tarEntry(name, body)))
    const sbom = Buffer.from(JSON.stringify({
      bomFormat: "CycloneDX", specVersion: "1.5",
      metadata: { component: { name: "maxrouter", version: "0.7.0",
        purl: "pkg:npm/maxrouter@0.7.0" } }, components: [] }))
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6", { "package/extension/old-only.txt": "old\n" }))
    try {
      // Previous update recorded extension/old-only.txt as shipped; 0.7 drops it.
      await mkdir(stateDir, { recursive: true })
      await writeFile(join(stateDir, "installed-files.json"), JSON.stringify({
        version: "0.6",
        files: [...Object.keys(installedFiles("0.6")), "extension/old-only.txt"]
      }))
      const deps = { installRoot, stateDir,
        fetchImpl: fakeFetch("0.7", tarball, sbom) }
      const check = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-check001" }, deps)
      expect(check).toMatchObject({ ok: true, state: "update-available",
        currentVersion: "0.6", latestVersion: "0.7" })
      const applied = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "upd-apply001" }, deps)
      expect(applied).toMatchObject({ ok: true, state: "updated",
        fromVersion: "0.6", toVersion: "0.7" })
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.7")
      expect(await readFile(join(installRoot, "extension/update.js"),
        "utf8")).toContain("0.7")
      await expect(lstat(join(installRoot, "extension/old-only.txt"))).rejects.toThrow()
      const state = JSON.parse(await readFile(
        join(stateDir, "installed-files.json"), "utf8"))
      expect(state.version).toBe("0.7")
      expect(state.files).toContain("extension/update.js")
      // A rollback backup of the replaced 0.6 files is kept.
      const last = JSON.parse(await readFile(
        join(stateDir, "last-update.json"), "utf8"))
      expect(last.fromVersion).toBe("0.6")
      expect(await readFile(join(stateDir, last.backupDir,
        "extension/background.js"), "utf8")).toContain("0.6")
      // Second apply is a precise not-newer refusal, never a downgrade.
      const again = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "upd-apply002" }, deps)
      expect(again).toMatchObject({ ok: false,
        error: "SELF_UPDATE_NOT_NEWER" })
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("digest mismatch leaves the install untouched", async () => {
    const tarball = tarGz(Object.entries(packageFiles("0.7"))
      .map(([name, body]) => tarEntry(name, body)))
    const sbom = Buffer.from("{}")
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      const fetchImpl = async (url) => {
        const good = fakeFetch("0.7", tarball, sbom)
        const response = await good(url)
        if (String(url).endsWith(".tgz"))
          return new Response(Buffer.concat([tarball, Buffer.from("x")]),
            { status: 200 })
        return response
      }
      const reply = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "upd-digest01" },
        { installRoot, stateDir, fetchImpl })
      expect(reply.ok).toBe(false)
      // Appended byte = size mismatch, named exactly (not digest).
      expect(reply.error).toBe("SELF_UPDATE_SIZE_MISMATCH")
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.6")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("mid-apply failure rolls every file back", async () => {
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      const files = Object.entries(packageFiles("0.7", {
        "package/extension/new-only.js": "// new\n"
      })).map(([path, body]) => ({ path, data: Buffer.from(body) }))
      let applied = 0
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion: "0.6", toVersion: "0.7",
        onFileApplied: () => { if (++applied === 2)
          throw new Error("injected failure") }
      })).rejects.toThrow("SELF_UPDATE_APPLY_FAILED")
      expect(await readFile(join(installRoot, "extension/background.js"),
        "utf8")).toContain("0.6")
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version).toBe("0.6.0")
      await expect(lstat(join(installRoot, "extension/new-only.js")))
        .rejects.toThrow()
      // Pre-existing files are restored, not deleted.
      expect(await readFile(join(installRoot, "extension/update.js"),
        "utf8")).toContain("0.6")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  // Symlink creation needs a privilege Windows CI may not grant;
  // probe-gated so it runs wherever creation is possible.
  test.skipIf(!canCreateSymlink)(
    "symlinked target refuses before any write", async () => {
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      const outside = join(root, "outside.js")
      await writeFile(outside, "outside\n")
      await rm(join(installRoot, "extension/background.js"))
      await symlink(outside, join(installRoot, "extension/background.js"))
      const files = Object.entries(packageFiles("0.7"))
        .map(([path, body]) => ({ path, data: Buffer.from(body) }))
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files, fromVersion: "0.6", toVersion: "0.7"
      })).rejects.toThrow("SELF_UPDATE_INSTALL_INVALID")
      expect(await readFile(outside, "utf8")).toBe("outside\n")
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version).toBe("0.6.0")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("package identity mismatch refuses (wrong name/version/key)", async () => {
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      for (const mutate of [
        (files) => { files["package/package.json"] =
          JSON.stringify({ name: "evil", version: "0.7.0" }) },
        (files) => { files["package/package.json"] =
          JSON.stringify({ name: "maxrouter", version: "0.8.0" }) },
        (files) => { const manifest = JSON.parse(
            files["package/extension/manifest.json"])
          manifest.key = "AAAA"
          files["package/extension/manifest.json"] =
            JSON.stringify(manifest) }
      ]) {
        const raw = packageFiles("0.7")
        mutate(raw)
        const files = Object.entries(raw)
          .map(([path, body]) => ({ path, data: Buffer.from(body) }))
        await expect(applyExtractedUpdate({
          installRoot, stateDir, files,
          fromVersion: "0.6", toVersion: "0.7"
        })).rejects.toThrow("SELF_UPDATE_PACKAGE_INVALID")
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe("self-update extension surface", () => {
  test("manifest gains a popup, no new permission or host access", async () => {
    const manifest = JSON.parse(await readFile(
      new URL("../../extension/manifest.json", import.meta.url), "utf8"))
    expect(manifest.permissions.sort()).toEqual(["nativeMessaging", "tabs"])
    expect(manifest.host_permissions).toHaveLength(8)
    expect(manifest.action.default_popup).toBe("popup.html")
    const popup = await readFile(
      new URL("../../extension/popup.html", import.meta.url), "utf8")
    expect(popup).toContain('id="maxrouter-update"')
    expect(popup).toContain("update.js")
  })
  test("extension never fetches GitHub itself; host owns the network", async () => {
    for (const rel of ["extension/background.js", "extension/update.js"]) {
      const source = await readFile(
        new URL(`../../${rel}`, import.meta.url), "utf8")
      expect(source).not.toContain("api.github.com")
      expect(source).not.toContain("fetch(")
    }
    const background = await readFile(new URL(
      "../../extension/background.js", import.meta.url), "utf8")
    expect(background).toContain("chrome.runtime.reload()")
    expect(background).toContain("setBadgeText")
  })
})

describe("self-update native host wiring", () => {
  test("host answers update requests itself; smuggled URL refused", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-self-update-host-"))
    const configDir = join(root, "config")
    const dataDir = join(root, "data")
    await mkdir(configDir, { recursive: true, mode: 0o700 })
    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    await writeFile(join(configDir, "existing-browser.token"),
      `${"a".repeat(64)}\n`, { mode: 0o600 })
    const host = spawn(process.execPath,
      [fileURLToPath(new URL("../../bin/maxrouter-native-host.mjs",
        import.meta.url))],
      { env: { ...process.env, MAXROUTER_CONFIG_DIR: configDir,
          MAXROUTER_BROWSER_DIR: dataDir },
        stdio: ["pipe", "pipe", "pipe"] })
    try {
      const reply = new Promise((resolve, reject) => {
        const decoder = new NativeMessageDecoder()
        const timer = setTimeout(
          () => reject(new Error("native host reply timeout")), 10000)
        host.stdout.on("data", (chunk) => {
          const messages = decoder.push(chunk)
          if (messages.length) { clearTimeout(timer); resolve(messages[0]) }
        })
        host.on("exit", (code) => {
          clearTimeout(timer)
          reject(new Error(`native host exited ${code}`))
        })
      })
      host.stdin.write(encodeNativeMessage({
        type: "self-update-apply", requestId: "upd-host0001",
        url: "https://evil.example/x.tgz"
      }))
      // Refused by shape before any network or file access: the
      // extension can never steer the pinned download.
      expect(await reply).toEqual({ requestId: "upd-host0001",
        ok: false, error: "SELF_UPDATE_REQUEST_INVALID" })
    } finally {
      host.stdin.end()
      host.kill()
      await rm(root, { recursive: true, force: true })
    }
    // One real native-host node process with a 10s reply
    // timer already past the 5s test default; measured
    // 911ms at load ~12. Assertions unchanged.
  }, 30000)
})

describe("self-update check cache and rate limit", () => {
  test("automatic check caches 6h; forced check refetches", async () => {
    const tarball = Buffer.from("x")
    const sbom = Buffer.from("{}")
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      let calls = 0
      const counting = async (url) => {
        calls++
        return fakeFetch("0.7", tarball, sbom)(url)
      }
      const deps = { installRoot, stateDir, fetchImpl: counting }
      const first = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-cache001" }, deps)
      const second = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-cache002" }, deps)
      expect(first.state).toBe("update-available")
      expect(second.state).toBe("update-available")
      expect(calls).toBe(1)
      const forced = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-cache003",
          force: true }, deps)
      expect(forced.state).toBe("update-available")
      expect(calls).toBe(2)
      // force is check-only and boolean-only in the closed shape.
      expect(validateSelfUpdateRequest(
        { type: "self-update-apply", requestId: "upd-cache004",
          force: true })).toBeNull()
      expect(validateSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-cache005",
          force: "yes" })).toBeNull()
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("GitHub rate limit is a precise state, not a generic failure", async () => {
    const { root, installRoot, stateDir } = await makeInstall("0.6",
      installedFiles("0.6"))
    try {
      const fetchImpl = async () => new Response("rate limited", {
        status: 403, headers: { "x-ratelimit-remaining": "0" }
      })
      const reply = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "upd-rate0001",
          force: true },
        { installRoot, stateDir, fetchImpl })
      expect(reply).toMatchObject({ ok: false,
        error: "SELF_UPDATE_RATE_LIMITED" })
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
