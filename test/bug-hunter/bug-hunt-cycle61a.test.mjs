// Bug hunt cycle 61a regressions (H60-4, H60-5, H60-6):
// symlinked-ancestor / planted-symlink data-loss and
// write-outside-install holes in uninstall and self-update.
import { describe, expect, test } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import {
  lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { runUninstall } from "../../src/browser/uninstall.mjs"
import {
  applyExtractedUpdate, handleSelfUpdateRequest
} from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const exists = (path) => lstat(path).then(() => true, () => false)
// Host platform over real temp homes: simulating "linux" on a
// Windows host refused the drive-letter home before preflight.
// On Windows the plan also deletes registry keys; the exec seam
// answers reg.exe's exact absent-key verdict so the test never
// touches the runner's real registry.
const absentRegistry = async () => ({ code: 1, stderr:
  "ERROR: The system was unable to find the specified registry key or value." })

describe.skipIf(!canCreateSymlink)("H60-4 uninstall aliased default", () => {
  test("foreign folder behind a symlinked ancestor is refused, "
    + "nothing deleted", async () => {
    const root = await mkdtemp(join(tmpdir(), "maxrouter-c61a-h604-"))
    try {
      const home = join(root, "home")
      const victim = join(root, "victim")
      await mkdir(join(home, ".local"), { recursive: true })
      await mkdir(join(victim, "maxrouter"), { recursive: true })
      await writeFile(join(victim, "maxrouter", "keep.txt"), "foreign\n")
      await symlink(victim, join(home, ".local", "share"), "junction")
      // A real default folder elsewhere in the plan must survive
      // the refusal too (preflight is all-or-nothing).
      await mkdir(join(home, ".config", "maxrouter"), { recursive: true })
      await writeFile(join(home, ".config", "maxrouter", "keep.txt"),
        "real default\n")
      await expect(runUninstall(
        { confirm: true, env: {}, home, platform: process.platform, exec: absentRegistry }))
        .rejects.toThrow(/UNINSTALL_UNSAFE:.*no MaxRouter ownership proof/)
      await expect(runUninstall(
        { confirm: true, env: {}, home, platform: process.platform, exec: absentRegistry }))
        .rejects.toThrow(/innerStage=uninstall-preflight-alias/)
      expect(await readFile(join(victim, "maxrouter", "keep.txt"),
        "utf8")).toBe("foreign\n")
      expect(await exists(join(home, ".config", "maxrouter", "keep.txt")))
        .toBe(true)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("owned folder behind a symlinked ancestor still uninstalls",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maxrouter-c61a-h604b-"))
      try {
        const home = join(root, "home")
        const elsewhere = join(root, "elsewhere")
        await mkdir(join(home, ".local"), { recursive: true })
        await mkdir(join(elsewhere, "maxrouter", "browser"),
          { recursive: true })
        await writeFile(join(elsewhere, "maxrouter",
          ".maxrouter-owned.json"),
          `${JSON.stringify({ owner: "maxrouter", version: 1,
            kind: "root" })}\n`)
        await symlink(elsewhere, join(home, ".local", "share"),
          "junction")
        const result = await runUninstall(
          { confirm: true, env: {}, home, platform: process.platform, exec: absentRegistry })
        expect(result.removed).toContain(
          join(home, ".local", "share", "maxrouter"))
        expect(await exists(join(elsewhere, "maxrouter"))).toBe(false)
      } finally { await rm(root, { recursive: true, force: true }) }
    })
  test("default folder at its expected location needs no proof",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maxrouter-c61a-h604c-"))
      try {
        const home = join(root, "home")
        await mkdir(join(home, ".local", "share", "maxrouter"),
          { recursive: true })
        await writeFile(join(home, ".local", "share", "maxrouter",
          "anything.txt"), "namespace by path\n")
        const result = await runUninstall(
          { confirm: true, env: {}, home, platform: process.platform, exec: absentRegistry })
        expect(result.removed).toContain(
          join(home, ".local", "share", "maxrouter"))
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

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
const installedFiles = (version, extra = {}) => Object.fromEntries(
  Object.entries(packageFiles(version, extra))
    .map(([rel, body]) => [rel.replace(/^package\//, ""), body]))
async function makeInstall(files) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c61a-su-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(files)) {
    const path = join(installRoot, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  return { root, installRoot, stateDir }
}
const EXTENSION_FILES = ["manifest.json", "background.js", "content.js",
  "popup.html", "popup.js", "update.js", "update.css"]

describe.skipIf(!canCreateSymlink)("H60-5 self-update apply TOCTOU", () => {
  test("parent swapped for a symlink mid-apply writes nothing "
    + "outside and rolls back", async () => {
    const { root, installRoot, stateDir } =
      await makeInstall(installedFiles("0.6"))
    try {
      const outside = join(root, "outside")
      await mkdir(outside)
      for (const name of EXTENSION_FILES)
        await writeFile(join(outside, name), `OUTSIDE ${name}\n`)
      const files = Object.entries(packageFiles("0.7"))
        .map(([path, body]) => ({ path, data: Buffer.from(body) }))
      let swapped = false
      await expect(applyExtractedUpdate({
        installRoot, stateDir, files,
        fromVersion: "0.6", toVersion: "0.7",
        onFileApplied: async () => {
          if (swapped) return
          swapped = true
          await rm(join(installRoot, "extension"),
            { recursive: true, force: true })
          await symlink(outside, join(installRoot, "extension"),
            "junction")
        }
      })).rejects.toThrow("SELF_UPDATE_INSTALL_INVALID")
      for (const name of EXTENSION_FILES)
        expect(await readFile(join(outside, name), "utf8"))
          .toBe(`OUTSIDE ${name}\n`)
      // The one file replaced before the swap was rolled back.
      expect(JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8")).version)
        .toBe("0.6.0")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("removal target behind a swapped parent is not deleted",
    async () => {
      const { root, installRoot, stateDir } = await makeInstall(
        installedFiles("0.6",
          { "package/extension/old-only.txt": "old\n" }))
      try {
        await mkdir(stateDir, { recursive: true })
        await writeFile(join(stateDir, "installed-files.json"),
          JSON.stringify({ version: "0.6",
            files: [...Object.keys(installedFiles("0.6")),
              "extension/old-only.txt"] }))
        const outside = join(root, "outside")
        await mkdir(outside)
        for (const name of [...EXTENSION_FILES, "old-only.txt"])
          await writeFile(join(outside, name), `OUTSIDE ${name}\n`)
        const files = Object.entries(packageFiles("0.7"))
          .map(([path, body]) => ({ path, data: Buffer.from(body) }))
        let applied = 0
        await expect(applyExtractedUpdate({
          installRoot, stateDir, files,
          fromVersion: "0.6", toVersion: "0.7",
          onFileApplied: async () => {
            // Swap only after every file is applied, so the
            // removal step is the one facing the symlink.
            if (++applied !== files.length) return
            await rm(join(installRoot, "extension"),
              { recursive: true, force: true })
            await symlink(outside, join(installRoot, "extension"),
              "junction")
          }
        })).rejects.toThrow("SELF_UPDATE_ROLLBACK_FAILED")
        expect(await readFile(join(outside, "old-only.txt"), "utf8"))
          .toBe("OUTSIDE old-only.txt\n")
        for (const name of EXTENSION_FILES)
          expect(await readFile(join(outside, name), "utf8"))
            .toBe(`OUTSIDE ${name}\n`)
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

const sha256 = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`
function tarEntry(name, data) {
  const body = Buffer.from(data ?? "")
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write("0000644\0", 100, 8, "ascii")
  header.write("0000000\0", 108, 8, "ascii")
  header.write("0000000\0", 116, 8, "ascii")
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`,
    124, 12, "ascii")
  header.write("00000000000\0", 136, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write("0", 156, 1, "ascii")
  header.write("ustar\0", 257, 6, "ascii")
  header.write("00", 263, 2, "ascii")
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
function fakeFetch(version, tarball, sbom) {
  return async (url) => {
    const text = String(url)
    if (text === "https://api.github.com/repos/ali-shortcuts/maxrouter/releases/latest")
      return new Response(JSON.stringify({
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
        ] }), { status: 200 })
    if (text.endsWith(`/v${version}/maxrouter-${version}.tgz`))
      return new Response(tarball, { status: 200 })
    if (text.endsWith(`/v${version}/sbom.cyclonedx.json`))
      return new Response(sbom, { status: 200 })
    return new Response("nope", { status: 404 })
  }
}
const sbomBytes = () => Buffer.from(JSON.stringify({
  bomFormat: "CycloneDX", specVersion: "1.5",
  metadata: { component: { name: "maxrouter", version: "0.7.0",
    purl: "pkg:npm/maxrouter@0.7.0" } }, components: [] }))

describe.skipIf(!canCreateSymlink)("H60-6 planted-symlink state writes",
  () => {
    test("check cache symlink target is not truncated", async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(installedFiles("0.6"))
      try {
        const victim = join(root, "victim.txt")
        await writeFile(victim, "PRECIOUS\n")
        await mkdir(stateDir, { recursive: true })
        await symlink(victim, join(stateDir, "last-check.json"))
        const reply = await handleSelfUpdateRequest(
          { type: "self-update-check", requestId: "upd-c61a0001",
            force: true },
          { installRoot, stateDir,
            fetchImpl: fakeFetch("0.6", Buffer.from("x"), sbomBytes()) })
        expect(reply).toMatchObject({ ok: true, state: "up-to-date" })
        expect(await readFile(victim, "utf8")).toBe("PRECIOUS\n")
        const cacheInfo = await lstat(join(stateDir, "last-check.json"))
        expect(cacheInfo.isSymbolicLink()).toBe(false)
        expect(JSON.parse(await readFile(
          join(stateDir, "last-check.json"), "utf8")).state)
          .toBe("up-to-date")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
    test("SBOM symlink target is not truncated by apply", async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(installedFiles("0.6"))
      try {
        const victim = join(root, "victim.txt")
        await writeFile(victim, "PRECIOUS\n")
        await mkdir(stateDir, { recursive: true })
        await symlink(victim, join(stateDir, "sbom.cyclonedx.json"))
        const tarball = tarGz(Object.entries(packageFiles("0.7"))
          .map(([name, body]) => tarEntry(name, body)))
        const reply = await handleSelfUpdateRequest(
          { type: "self-update-apply", requestId: "upd-c61a0002" },
          { installRoot, stateDir,
            fetchImpl: fakeFetch("0.7", tarball, sbomBytes()) })
        expect(reply).toMatchObject({ ok: true, state: "updated" })
        expect(await readFile(victim, "utf8")).toBe("PRECIOUS\n")
        const sbomInfo = await lstat(join(stateDir, "sbom.cyclonedx.json"))
        expect(sbomInfo.isSymbolicLink()).toBe(false)
        expect(await readFile(join(stateDir, "sbom.cyclonedx.json"),
          "utf8")).toContain("CycloneDX")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
    test("symlinked state directory receives no check cache",
      async () => {
        const { root, installRoot } =
          await makeInstall(installedFiles("0.6"))
        try {
          const outside = join(root, "outside-state")
          await mkdir(outside)
          const stateDir = join(root, "state-link")
          await symlink(outside, stateDir, "junction")
          const reply = await handleSelfUpdateRequest(
            { type: "self-update-check", requestId: "upd-c61a0003",
              force: true },
            { installRoot, stateDir,
              fetchImpl: fakeFetch("0.6", Buffer.from("x"),
                sbomBytes()) })
          expect(reply).toMatchObject({ ok: true, state: "up-to-date" })
          expect(await exists(join(outside, "last-check.json")))
            .toBe(false)
        } finally { await rm(root, { recursive: true, force: true }) }
      })
  })
