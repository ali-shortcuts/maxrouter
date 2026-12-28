// Bug-hunt cycle 70, fixer lane regression (H69-8, H69-9).
//
// H69-8: existing-browser setup checked only that the extension
// manifest carried some non-empty key, so a package whose key was
// not the pinned MaxRouter identity key installed the native-host
// bridge for the pinned extension ID and reported success, while
// the extension in that package loads under a different ID and
// could never connect. The key must now equal the pinned value
// exactly, refusing before any write at setup-validate.
//
// H69-9: self-update replaces files one by one; a crash mid-apply
// after package.json and extension/manifest.json had landed left
// a mixed install whose version files claimed the new release, so
// the update check answered "up-to-date" forever. An apply journal
// is now written before the first install mutation and cleared
// only after the complete apply verifies (or a rollback fully
// restores the prior install). Journal present means the check
// refuses SELF_UPDATE_INCOMPLETE_APPLY at inner stage
// update-apply, and apply re-applies the complete release as the
// repair, even at the version the mixed install claims.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import {
  lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setupExistingBrowser }
  from "../../src/browser/existing-browser-setup.mjs"
import {
  applyExtractedUpdate, handleSelfUpdateRequest,
  SELF_UPDATE_APPLY_JOURNAL
} from "../../src/browser/self-update.mjs"
import {
  EXISTING_BROWSER_EXTENSION_ID, EXISTING_BROWSER_EXTENSION_KEY
} from "../../src/browser/existing-browser.mjs"
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c70-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
const capture = async (promise) => {
  try { await promise } catch (error) { return error }
  throw new Error("expected a refusal")
}

const SITE_PATTERNS = [
  "https://duck.ai/*", "https://g4f.dev/*",
  "https://askai.free/*", "https://t3.chat/*",
  "https://gemmaai.online/*", "https://app.infinall.ai/*",
  "https://arena.ai/*", "https://chat.deepseek.com/*"
]
const validManifest = () => ({
  manifest_version: 3, name: "MaxRouter Existing Browser",
  version: "0.8", key: EXISTING_BROWSER_EXTENSION_KEY,
  background: { service_worker: "background.js" },
  action: { default_popup: "popup.html" },
  permissions: ["nativeMessaging", "tabs"],
  host_permissions: [...SITE_PATTERNS],
  content_scripts: [{ js: ["content.js"], matches: [...SITE_PATTERNS] }]
})
const fakePackage = async (dir, manifest) => {
  const root = join(dir, "pkg")
  await mkdir(join(root, "bin"), { recursive: true })
  await mkdir(join(root, "extension"), { recursive: true })
  await writeFile(join(root, "bin", "maxrouter-native-host.mjs"),
    "// native host\n")
  await writeFile(join(root, "extension", "manifest.json"),
    JSON.stringify(manifest))
  await writeFile(join(root, "extension", "background.js"), "// bg\n")
  await writeFile(join(root, "extension", "content.js"), "// cs\n")
  await writeFile(join(root, "extension", "popup.html"),
    '<script src="popup.js"></script>\n')
  await writeFile(join(root, "extension", "popup.js"), "// popup\n")
  return root
}
const setupArgs = (dir, packageRoot) => ({
  env: { MAXROUTER_CONFIG_DIR: join(dir, "config") },
  home: join(dir, "home"), platform: process.platform,
  execPath: process.execPath, packageRoot
})

describe("setup pinned extension identity key (H69-8)", () => {
  test("missing, empty, non-text and foreign keys refuse, "
    + "nothing written", async () => {
    const foreignKey = Buffer.from("a different public key")
      .toString("base64")
    const cases = [
      (m) => { delete m.key },
      (m) => { m.key = "" },
      (m) => { m.key = 42 },
      (m) => { m.key = null },
      (m) => { m.key = foreignKey },
      // One character off the pinned key is a different identity.
      (m) => {
        m.key = EXISTING_BROWSER_EXTENSION_KEY.slice(0, -4) + "AAAA"
      }
    ]
    for (const mutate of cases) {
      await withTemp(async (dir) => {
        const manifest = validManifest()
        mutate(manifest)
        const packageRoot = await fakePackage(dir, manifest)
        const error = await capture(
          setupExistingBrowser(setupArgs(dir, packageRoot)))
        expect(error.code)
          .toBe("EXISTING_BROWSER_HOST_PATH_INVALID")
        expect(error.innerStage).toBe("setup-validate")
        expect(error.message)
          .toContain("pinned MaxRouter identity key")
        expect(error.message)
          .toContain(EXISTING_BROWSER_EXTENSION_ID)
        expect(error.message).toContain("Nothing was written")
        // The foreign key itself is never echoed.
        expect(error.message).not.toContain(foreignKey)
        expect(error.nextStep).toContain("setup again")
        expect(await readdir(dir)).toEqual(["pkg"])
      })
    }
  }, 30_000)

  test("the pinned key still installs", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, validManifest())
      const result = await setupExistingBrowser(
        setupArgs(dir, packageRoot))
      expect(result.extensionId)
        .toBe(EXISTING_BROWSER_EXTENSION_ID)
// Real temp homes run under the HOST platform: simulating
// "linux" on a Windows host made absoluteEnvPath refuse the
// drive-letter pin/home as a relative POSIX path before the
// setup logic under test ever ran (CI round 4: every setup
// test failed on windows-latest, Ubuntu green). Installed
// names follow the host: .bat wrapper plus the registry file
// on Windows, .sh wrapper elsewhere.
      expect((await readdir(join(dir, "config"))).sort())
        .toEqual(process.platform === "win32"
  ? ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-existing-browser.reg", "maxrouter-native-host.bat"]
  : ["com.maxrouter.browser.json", "existing-browser.token",
      "maxrouter-native-host.sh"])
    })
  })
})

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
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `,
    148, 8, "ascii")
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  body.copy(padded)
  return Buffer.concat([header, padded])
}
const tarGz = (entries) => gzipSync(Buffer.concat(
  [...entries, Buffer.alloc(1024)]))
const sha256 = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

function packageFiles(version) {
  return {
    "package/package.json": JSON.stringify(
      { name: "maxrouter", version: `${version}.0` }),
    "package/extension/manifest.json": JSON.stringify({
      manifest_version: 3, name: "MaxRouter Existing Browser",
      version, key: EXISTING_BROWSER_EXTENSION_KEY
    }),
    "package/extension/background.js": `// background ${version}\n`,
    "package/extension/content.js": `// content ${version}\n`,
    "package/extension/popup.html":
      '<script src="popup.js"></script>\n',
    "package/extension/popup.js": `// popup ${version}\n`,
    "package/extension/update.js": `// update ${version}\n`,
    "package/extension/update.css": `/* update ${version} */\n`,
    "package/bin/maxrouter-native-host.mjs": `// host ${version}\n`,
    "package/bin/maxrouter.mjs": `// cli ${version}\n`,
    "package/bin/maxrouter-mcp.mjs": `// mcp ${version}\n`,
    "package/src/browser/self-update.mjs":
      `// self-update ${version}\n`,
    "package/src/browser/existing-browser.mjs":
      `// bridge ${version}\n`,
    "package/src/browser/extension-popup.mjs":
      `// popup-host ${version}\n`,
    "package/src/browser/profiles.mjs": `// profiles ${version}\n`,
    "package/src/browser/bug-monitor.mjs": `// monitor ${version}\n`
  }
}
const installedFiles = (version) => Object.fromEntries(
  Object.entries(packageFiles(version))
    .map(([rel, body]) => [rel.replace(/^package\//, ""), body]))
async function makeInstall(version) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c70-upd-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(installedFiles(version))) {
    await mkdir(dirname(join(installRoot, rel)), { recursive: true })
    await writeFile(join(installRoot, rel), body)
  }
  await mkdir(stateDir, { recursive: true })
  return { root, installRoot, stateDir }
}
function fakeFetch(version, tarball, sbom, counter = null) {
  return async (url) => {
    if (counter) counter.calls++
    const text = String(url)
    if (text === "https://api.github.com/repos/"
        + "ali-shortcuts/maxrouter/releases/latest")
      return new Response(JSON.stringify({
        tag_name: `v${version}`, draft: false, prerelease: false,
        assets: [
          { name: `maxrouter-${version}.tgz`, size: tarball.length,
            digest: sha256(tarball),
            browser_download_url: "https://github.com/"
              + "ali-shortcuts/maxrouter/releases/download/"
              + `v${version}/maxrouter-${version}.tgz` },
          { name: "sbom.cyclonedx.json", size: sbom.length,
            digest: sha256(sbom),
            browser_download_url: "https://github.com/"
              + "ali-shortcuts/maxrouter/releases/download/"
              + `v${version}/sbom.cyclonedx.json` }
        ] }), { status: 200,
        headers: { "content-type": "application/json" } })
    if (text.endsWith(`/v${version}/maxrouter-${version}.tgz`))
      return new Response(tarball, { status: 200 })
    if (text.endsWith(`/v${version}/sbom.cyclonedx.json`))
      return new Response(sbom, { status: 200 })
    return new Response("nope", { status: 404 })
  }
}
const releaseAssets = (version) => ({
  tarball: tarGz(Object.entries(packageFiles(version))
    .map(([name, body]) => tarEntry(name, body))),
  sbom: Buffer.from(JSON.stringify({
    bomFormat: "CycloneDX", specVersion: "1.5",
    metadata: { component: { name: "maxrouter",
      version: `${version}.0`,
      purl: `pkg:npm/maxrouter@${version}.0` } },
    components: [] }))
})
const plantJournal = (stateDir, fromVersion, toVersion) =>
  writeFile(join(stateDir, SELF_UPDATE_APPLY_JOURNAL),
    `${JSON.stringify({ owner: "maxrouter", version: 1,
      kind: "self-update-apply-journal", fromVersion, toVersion,
      backupDir: `backup-${fromVersion}-planted`,
      at: new Date().toISOString() })}\n`)

describe("self-update crash mid-apply journal (H69-9)", () => {
  test("journal exists during apply, cleared after verified "
    + "complete apply and after full rollback", async () => {
    const { root, installRoot, stateDir } = await makeInstall("0.7")
    try {
      const files = Object.entries(packageFiles("0.8"))
        .map(([path, body]) => ({ path, data: Buffer.from(body) }))
      let journalDuringApply = null
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion: "0.7", toVersion: "0.8",
        onFileApplied: async () => {
          journalDuringApply ??= JSON.parse(await readFile(
            join(stateDir, SELF_UPDATE_APPLY_JOURNAL), "utf8"))
        }
      })
      expect(result.state).toBe("updated")
      expect(journalDuringApply).toMatchObject({
        kind: "self-update-apply-journal",
        fromVersion: "0.7", toVersion: "0.8" })
      expect(existsSync(join(stateDir, SELF_UPDATE_APPLY_JOURNAL)))
        .toBe(false)
      // A mid-apply failure that fully rolls back also clears it:
      // the prior complete install stands again.
      const failing = Object.entries(packageFiles("0.9"))
        .map(([path, body]) => ({ path, data: Buffer.from(body) }))
      let applied = 0
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files: failing,
        fromVersion: "0.8", toVersion: "0.9",
        onFileApplied: () => {
          if (++applied === 2) throw new Error("injected failure")
        }
      })).rejects.toThrow("SELF_UPDATE_APPLY_FAILED")
      expect(existsSync(join(stateDir, SELF_UPDATE_APPLY_JOURNAL)))
        .toBe(false)
      expect(await readFile(join(installRoot,
        "extension/background.js"), "utf8")).toContain("0.8")
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("mixed install claiming the latest version never checks "
    + "up-to-date; apply repairs it", async () => {
    // Crash shape: version files already 0.8, the rest still 0.7,
    // journal left behind, and a fresh cache claiming up-to-date.
    const { root, installRoot, stateDir } = await makeInstall("0.7")
    try {
      for (const rel of ["package.json", "extension/manifest.json"])
        await writeFile(join(installRoot, rel),
          installedFiles("0.8")[rel])
      await plantJournal(stateDir, "0.7", "0.8")
      await writeFile(join(stateDir, "last-check.json"),
        JSON.stringify({ state: "up-to-date",
          currentVersion: "0.8", latestVersion: "0.8",
          at: Date.now() }))
      const { tarball, sbom } = releaseAssets("0.8")
      const counter = { calls: 0 }
      const deps = { installRoot, stateDir,
        fetchImpl: fakeFetch("0.8", tarball, sbom, counter) }
      const check = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "c70-check001" },
        deps)
      expect(check.ok).toBe(false)
      expect(check.error).toBe("SELF_UPDATE_INCOMPLETE_APPLY")
      expect(check.state).toBeUndefined()
      expect(check.detail).toMatchObject({
        innerStage: "update-apply",
        fromVersion: "0.7", toVersion: "0.8" })
      expect(check.detail.why).toContain("did not finish applying")
      expect(check.detail.where).toContain("apply journal")
      expect(check.detail.nextStep).toContain("Update now")
      expect(check.detail.nextStep)
        .toContain("Do not treat this install as up to date")
      // The refusal needs no network and never serves the cache.
      expect(counter.calls).toBe(0)
      // Repair: applying the same complete release fixes every
      // file, clears the journal, and only then check is honest.
      const applied = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "c70-apply001" },
        deps)
      expect(applied).toMatchObject({ ok: true, state: "updated",
        fromVersion: "0.8", toVersion: "0.8" })
      expect(await readFile(join(installRoot,
        "extension/background.js"), "utf8")).toContain("0.8")
      expect(existsSync(join(stateDir, SELF_UPDATE_APPLY_JOURNAL)))
        .toBe(false)
      const recheck = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "c70-check002",
          force: true }, deps)
      expect(recheck).toMatchObject({ ok: true,
        state: "up-to-date", currentVersion: "0.8",
        latestVersion: "0.8" })
      // Without a journal the same-version apply still refuses.
      const again = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "c70-apply002" },
        deps)
      expect(again).toMatchObject({ ok: false,
        error: "SELF_UPDATE_NOT_NEWER" })
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("corrupt journal and journal newer than the release "
    + "refuse incomplete, never up-to-date or downgrade",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall("0.8")
      try {
        const { tarball, sbom } = releaseAssets("0.8")
        const deps = { installRoot, stateDir,
          fetchImpl: fakeFetch("0.8", tarball, sbom) }
        await writeFile(join(stateDir, SELF_UPDATE_APPLY_JOURNAL),
          "{not json")
        const corrupt = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "c70-check003" },
          deps)
        expect(corrupt).toMatchObject({ ok: false,
          error: "SELF_UPDATE_INCOMPLETE_APPLY" })
        expect(corrupt.detail.innerStage).toBe("update-apply")
        expect(corrupt.detail.fromVersion).toBeUndefined()
        const corruptApply = await handleSelfUpdateRequest(
          { type: "self-update-apply", requestId: "c70-apply003" },
          deps)
        expect(corruptApply).toMatchObject({ ok: false,
          error: "SELF_UPDATE_INCOMPLETE_APPLY" })
        // Journal for a release newer than latest: no downgrade
        // repair, the incomplete state is named instead.
        await plantJournal(stateDir, "0.8", "0.9")
        const newer = await handleSelfUpdateRequest(
          { type: "self-update-apply", requestId: "c70-apply004" },
          deps)
        expect(newer).toMatchObject({ ok: false,
          error: "SELF_UPDATE_INCOMPLETE_APPLY" })
        expect(newer.detail).toMatchObject({
          fromVersion: "0.8", toVersion: "0.9" })
        expect(await lstat(join(stateDir,
          SELF_UPDATE_APPLY_JOURNAL))).toBeTruthy()
      } finally { await rm(root, { recursive: true, force: true }) }
    }, 30_000)

  test("monitor pinpoints incomplete apply exactly", () => {
    expect(BUG_INNER_STAGES).toContain("update-apply")
    const event = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: Object.assign(
        new Error("SELF_UPDATE_INCOMPLETE_APPLY"),
        { innerStage: "update-apply" }),
      retry: { dispatched: false } })
    expect(event.detail.cause).toBe("update-failed")
    expect(event.detail.nextAction).toBe("repair-update-manually")
    expect(event.detail.innerStage).toBe("update-apply")
    // Even unstamped, the code alone pinpoints the stage.
    const bare = sanitizeBugEvent({
      site: "arena", operation: "chat", stage: "chat-turn",
      outcome: "failed",
      error: new Error("SELF_UPDATE_INCOMPLETE_APPLY"),
      retry: { dispatched: false } })
    expect(bare.detail.innerStage).toBe("update-apply")
  })
})
