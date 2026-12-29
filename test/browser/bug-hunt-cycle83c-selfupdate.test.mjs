// Bug hunt cycle 83, fixer lane C regressions (H81-4, H81-5,
// H81-6).
//
// H81-4: an archive carrying both a file and a directory with
// colliding prefix paths (package/extension/collide as a file
// beside package/extension/collide/inner.js, in either order, an
// explicit directory entry wearing a file's path, or a case
// variant of either) passed archive validation. Apply then failed
// mid-transaction and rollback left the empty collide/ directory
// behind, so every later update carrying collide as a file
// refused at preflight forever: one bad release bricked all later
// updates. Colliding prefixes now refuse at archive validation,
// before any install or state file is written, and a later good
// update still applies.
//
// H81-5: the case-only-rename removal fold covered win32 only.
// On macOS's default case-insensitive filesystem,
// extension/Background.js recorded by the previous update and
// extension/background.js in the new release are the same file,
// so the removal step deleted the file apply had just written.
// darwin now folds like win32. The darwin row is simulated on
// this Linux host (platform parameter only); real macOS
// execution is NOT_RUN here.
//
// H81-6: a mixed-version install was judged by its OLDEST half
// (package.json 0.6 beside extension/manifest.json 0.9 reported
// 0.6), so a 0.8 release looked like an update and applying it
// downgraded the 0.9 half. The newest proven half is now the
// floor for every version comparison: a release below it is
// ahead-of-release / NOT_NEWER (incomplete beside a journal),
// never applied, and a stale check cache cannot resurrect the
// downgrade. Repair is preserved where it is not a downgrade:
// a mixed install whose newest half equals the latest release
// still offers and applies that complete release.
// Fixture evidence only; no live claim.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import {
  lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  applyExtractedUpdate, handleSelfUpdateRequest, parseTarGz,
  SELF_UPDATE_APPLY_JOURNAL
} from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const sha256 = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`

function tarEntry(name, data, typeflag = "0") {
  const body = Buffer.from(data ?? "")
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write("0000644\0", 100, 8, "ascii")
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`,
    124, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write(typeflag, 156, 1, "ascii")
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
    "package/src/browser/self-update.mjs":
      `// self-update ${version}\n`,
    "package/src/browser/existing-browser.mjs":
      `// bridge ${version}\n`,
    "package/src/browser/extension-popup.mjs":
      `// popup-host ${version}\n`,
    "package/src/browser/profiles.mjs": `// profiles ${version}\n`,
    "package/src/browser/bug-monitor.mjs": `// monitor ${version}\n`,
    ...extra
  }
}
const asFiles = (raw) => Object.entries(raw)
  .map(([path, body]) => ({ path, data: Buffer.from(body) }))
const installedFiles = (version, extra = {}) => Object.fromEntries(
  Object.entries(packageFiles(version, extra))
    .map(([rel, body]) => [rel.replace(/^package\//, ""), body]))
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
function fakeFetch(version, counter) {
  const tarball = tarGz(Object.entries(packageFiles(version))
    .map(([name, body]) => tarEntry(name, body)))
  const sbom = sbomFor(version)
  return async (url) => {
    const text = String(url)
    counter.urls.push(text)
    if (text.endsWith("/releases/latest"))
      return new Response(
        JSON.stringify(releaseJson(version, tarball, sbom)),
        { status: 200 })
    if (text.endsWith(`maxrouter-${version}.tgz`))
      return new Response(tarball, { status: 200 })
    if (text.endsWith("sbom.cyclonedx.json"))
      return new Response(sbom, { status: 200 })
    return new Response("nope", { status: 404 })
  }
}
async function makeInstall(installed) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle83c-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(installed)) {
    const path = join(installRoot, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, "installed-files.json"),
    JSON.stringify({ version: "0.6", files: Object.keys(installed) }))
  return { root, installRoot, stateDir }
}
const expectInstallUntouched = async (installRoot, installed) => {
  for (const [rel, body] of Object.entries(installed))
    expect(await readFile(join(installRoot, rel), "utf8")).toBe(body)
}
// Rewrite one identity half of an installed fixture to another
// version, keeping every other field (key included) exact.
async function setHalfVersion(installRoot, rel, version) {
  const path = join(installRoot, rel)
  const parsed = JSON.parse(await readFile(path, "utf8"))
  parsed.version = rel === "package.json" ? `${version}.0` : version
  await writeFile(path, JSON.stringify(parsed))
  return parsed
}

describe("archive file/dir prefix collision (H81-4)", () => {
  test("every colliding shape refuses at archive validation", () => {
    const colliding = [
      // Child first: the order that left the bricking directory.
      [tarEntry("package/extension/collide/inner.js", "// inner\n"),
        tarEntry("package/extension/collide", "file\n")],
      [tarEntry("package/extension/collide", "file\n"),
        tarEntry("package/extension/collide/inner.js", "// inner\n")],
      // Explicit directory entry wearing a file's path, both orders.
      [tarEntry("package/extension/collide/", "", "5"),
        tarEntry("package/extension/collide", "file\n")],
      [tarEntry("package/extension/collide", "file\n"),
        tarEntry("package/extension/collide/", "", "5")],
      // Directory entry below a file.
      [tarEntry("package/extension/collide", "file\n"),
        tarEntry("package/extension/collide/sub/", "", "5")],
      // Case variants collide on case-insensitive filesystems.
      [tarEntry("package/extension/Collide", "file\n"),
        tarEntry("package/extension/collide/inner.js", "// inner\n")],
      [tarEntry("package/extension/collide/inner.js", "// inner\n"),
        tarEntry("package/extension/COLLIDE", "file\n")]
    ]
    for (const entries of colliding) {
      let error = null
      try { parseTarGz(tarGz(entries)) } catch (caught) {
        error = caught
      }
      expect(error?.message).toBe("SELF_UPDATE_ARCHIVE_INVALID")
      expect(error.innerStage).toBe("archive-validate")
      expect(error.detail.why).toContain("collid")
      expect(error.detail.where)
        .toContain("before any install file is replaced")
      expect(error.detail.innerStage).toBe("archive-validate")
      expect(error.detail.nextStep).toContain("Nothing was changed")
      expect(error.detail.nextStep)
        .toContain("Do not retry this release")
    }
    // Near misses stay installable: a dotted sibling file, and a
    // directory entry that is the parent of a shipped file.
    expect(parseTarGz(tarGz([
      tarEntry("package/extension/collide.js", "// sibling\n"),
      tarEntry("package/extension/collide/inner.js", "// inner\n")
    ]))).toHaveLength(2)
    expect(parseTarGz(tarGz([
      tarEntry("package/extension/collide/", "", "5"),
      tarEntry("package/extension/collide/inner.js", "// inner\n")
    ]))).toHaveLength(1)
  })

  test("refusal leaves old install untouched; later good update "
    + "still applies", async () => {
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      const colliding = [
        ...asFiles(packageFiles("0.7")),
        { path: "package/extension/collide/inner.js",
          data: Buffer.from("// inner 0.7\n") },
        { path: "package/extension/collide",
          data: Buffer.from("file 0.7\n") }
      ]
      let error = null
      try {
        await applyExtractedUpdate({ installRoot, stateDir,
          files: colliding, fromVersion: "0.6", toVersion: "0.7" })
      } catch (caught) { error = caught }
      expect(error?.message).toBe("SELF_UPDATE_ARCHIVE_INVALID")
      expect(error.innerStage).toBe("archive-validate")
      expect(error.detail.why).toContain("collid")
      expect(error.detail.nextStep).toContain("Nothing was changed")
      await expectInstallUntouched(installRoot, installed)
      // No bricking empty directory, no journal/backup/state write.
      await expect(lstat(join(installRoot, "extension/collide")))
        .rejects.toThrow()
      expect((await readdir(stateDir)).sort())
        .toEqual(["installed-files.json"])
      // The later good release carrying collide as a plain file
      // applies cleanly over the untouched install.
      const good = asFiles(packageFiles("0.7", {
        "package/extension/collide": "file 0.7\n" }))
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: good,
        fromVersion: "0.6", toVersion: "0.7" })
      expect(result.state).toBe("updated")
      expect(await readFile(
        join(installRoot, "extension/collide"), "utf8"))
        .toBe("file 0.7\n")
      expect(await readFile(
        join(installRoot, "extension/background.js"), "utf8"))
        .toContain("0.7")
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
})

describe("macOS case-only rename is not a removal (H81-5)", () => {
  test("darwin folds case in the removal set (simulated)", async () => {
    const installed = installedFiles("0.6", {
      "package/extension/Background.js": "// old case spelling\n" })
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: asFiles(packageFiles("0.7")),
        fromVersion: "0.6", toVersion: "0.7", platform: "darwin" })
      // On a case-insensitive filesystem the old spelling IS the
      // file just written; classifying it as dropped deleted it.
      expect(result.filesRemoved).toBe(0)
      expect(await readFile(
        join(installRoot, "extension/background.js"), "utf8"))
        .toContain("0.7")
      // The host filesystem decides the spelling outcome, not
      // the simulated platform: on a case-sensitive filesystem
      // (Linux) the old spelling is a distinct file and survives
      // byte for byte; on a case-insensitive one (real macOS,
      // and the Windows CI host this simulated-darwin test also
      // runs on) it IS the file just written, so it carries the
      // new content and no second spelling exists. Real macOS
      // execution is NOT_RUN on a Linux host.
      const spellings = (await readdir(join(installRoot, "extension")))
        .filter((name) => name.toLowerCase() === "background.js")
      if (spellings.length === 2)
        expect(await readFile(
          join(installRoot, "extension/Background.js"), "utf8"))
          .toBe("// old case spelling\n")
      else {
        expect(spellings).toHaveLength(1)
        expect(await readFile(
          join(installRoot, "extension/Background.js"), "utf8"))
          .toContain("0.7")
        expect(await readFile(
          join(installRoot, "extension/Background.js"), "utf8"))
          .not.toContain("old case spelling")
      }
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("archive case duplicates refuse under darwin too", async () => {
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      const files = asFiles(packageFiles("0.7", {
        "package/extension/Background.js": "// duplicate case\n" }))
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion: "0.6", toVersion: "0.7", platform: "darwin" }))
        .rejects.toThrow("SELF_UPDATE_ARCHIVE_INVALID")
      await expectInstallUntouched(installRoot, installed)
      expect((await readdir(stateDir)).sort())
        .toEqual(["installed-files.json"])
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
})

describe("mixed-version install never downgrades (H81-6)", () => {
  test("release between the halves is ahead, never applied",
    async () => {
    for (const newestHalf of ["extension/manifest.json",
        "package.json"]) {
      const installed = installedFiles("0.6")
      const { root, installRoot, stateDir } =
        await makeInstall(installed)
      try {
        await setHalfVersion(installRoot, newestHalf, "0.9")
        const before = {}
        for (const rel of Object.keys(installed))
          before[rel] = await readFile(join(installRoot, rel), "utf8")
        const counter = { urls: [] }
        const deps = { installRoot, stateDir,
          fetchImpl: fakeFetch("0.8", counter) }
        const check = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "c83c-check01",
            force: true }, deps)
        expect(check).toMatchObject({ ok: true,
          state: "ahead-of-release", currentVersion: "0.9",
          latestVersion: "0.8" })
        const applied = await handleSelfUpdateRequest(
          { type: "self-update-apply", requestId: "c83c-apply01" },
          deps)
        expect(applied).toMatchObject({ ok: false,
          error: "SELF_UPDATE_NOT_NEWER" })
        // Refused before any asset download; install byte-exact.
        expect(counter.urls.filter((url) =>
          url.endsWith(".tgz") || url.endsWith(".json")
            && !url.endsWith("/releases/latest"))).toEqual([])
        await expectInstallUntouched(installRoot, before)
        await expect(lstat(join(stateDir,
          SELF_UPDATE_APPLY_JOURNAL))).rejects.toThrow()
      } finally { await rm(root, { recursive: true, force: true }) }
    }
  }, 30_000)

  test("direct apply below the newest half refuses before writes",
    async () => {
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      await setHalfVersion(installRoot, "extension/manifest.json",
        "0.9")
      const before = {}
      for (const rel of Object.keys(installed))
        before[rel] = await readFile(join(installRoot, rel), "utf8")
      let error = null
      try {
        await applyExtractedUpdate({ installRoot, stateDir,
          files: asFiles(packageFiles("0.8")),
          fromVersion: "0.6", toVersion: "0.8" })
      } catch (caught) { error = caught }
      expect(error?.message).toBe("SELF_UPDATE_NOT_NEWER")
      expect(error.innerStage).toBe("update-apply")
      expect(error.detail.why).toContain("0.9")
      expect(error.detail.why).toContain("downgrad")
      expect(error.detail.where)
        .toContain("before any install file is replaced")
      expect(error.detail.innerStage).toBe("update-apply")
      expect(error.detail.nextStep).toContain("Nothing was changed")
      await expectInstallUntouched(installRoot, before)
      expect((await readdir(stateDir)).sort())
        .toEqual(["installed-files.json"])
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("stale cache cannot resurrect the downgrade offer",
    async () => {
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      await setHalfVersion(installRoot, "package.json", "0.9")
      // Cache minted when the install still read as plain 0.6.
      await writeFile(join(stateDir, "last-check.json"),
        JSON.stringify({ state: "update-available",
          currentVersion: "0.6", latestVersion: "0.8",
          at: Date.now() }))
      const counter = { urls: [] }
      const deps = { installRoot, stateDir,
        fetchImpl: fakeFetch("0.8", counter) }
      const check = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "c83c-check02" }, deps)
      expect(check).toMatchObject({ ok: true,
        state: "ahead-of-release", currentVersion: "0.9",
        latestVersion: "0.8" })
      expect(counter.urls).toHaveLength(1)
      // The fresh verdict caches consistently: a second check is
      // served without another fetch and still offers no downgrade.
      const cached = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "c83c-check03" }, deps)
      expect(cached).toMatchObject({ ok: true,
        state: "ahead-of-release", currentVersion: "0.9",
        latestVersion: "0.8" })
      expect(counter.urls).toHaveLength(1)
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("journal repair never downgrades below the newest half",
    async () => {
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      await setHalfVersion(installRoot, "extension/manifest.json",
        "0.9")
      await writeFile(join(stateDir, SELF_UPDATE_APPLY_JOURNAL),
        `${JSON.stringify({ owner: "maxrouter", version: 1,
          kind: "self-update-apply-journal", fromVersion: "0.6",
          toVersion: "0.7", backupDir: "backup-0.6-planted",
          at: new Date().toISOString() })}\n`)
      const before = {}
      for (const rel of Object.keys(installed))
        before[rel] = await readFile(join(installRoot, rel), "utf8")
      const counter = { urls: [] }
      const applied = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "c83c-apply02" },
        { installRoot, stateDir, fetchImpl: fakeFetch("0.8", counter) })
      expect(applied).toMatchObject({ ok: false,
        error: "SELF_UPDATE_INCOMPLETE_APPLY" })
      await expectInstallUntouched(installRoot, before)
      expect(await lstat(join(stateDir, SELF_UPDATE_APPLY_JOURNAL)))
        .toBeTruthy()
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)

  test("repair at the newest half still applies (no downgrade)",
    async () => {
    // Manifest already 0.7, package.json stale at 0.6, latest 0.7:
    // applying the complete 0.7 release repairs without lowering
    // either half, so it must still be offered and applied.
    const installed = installedFiles("0.6")
    const { root, installRoot, stateDir } = await makeInstall(installed)
    try {
      await setHalfVersion(installRoot, "extension/manifest.json",
        "0.7")
      const counter = { urls: [] }
      const deps = { installRoot, stateDir,
        fetchImpl: fakeFetch("0.7", counter) }
      const check = await handleSelfUpdateRequest(
        { type: "self-update-check", requestId: "c83c-check04",
          force: true }, deps)
      expect(check).toMatchObject({ ok: true,
        state: "update-available", currentVersion: "0.6",
        latestVersion: "0.7" })
      const applied = await handleSelfUpdateRequest(
        { type: "self-update-apply", requestId: "c83c-apply03" }, deps)
      expect(applied).toMatchObject({ ok: true, state: "updated",
        fromVersion: "0.6", toVersion: "0.7" })
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version)
        .toBe("0.7.0")
      expect(JSON.parse(await readFile(
        join(installRoot, "extension/manifest.json"), "utf8")).version)
        .toBe("0.7")
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
})
