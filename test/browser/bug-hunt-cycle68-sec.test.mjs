// Bug-hunt cycle 68, fixer lane B regression (H67-3, H67-7,
// H67-8).
//
// H67-3: existing-browser setup validated only that the required
// manifest pieces were present, so a package whose extension
// also declared cookies/debugger/scripting/webRequest, an
// <all_urls> host permission or content-script match,
// externally_connectable, or optional permissions was accepted
// and the native-host bridge installed for it. The permission
// set is now exact (nativeMessaging + tabs, the eight site host
// permissions, no optional/externally-connectable/web-accessible
// surface) and any extra piece refuses before any write, naming
// it at inner stage setup-validate.
//
// H67-7: the self-update archive guard for node_modules/.git
// matched exact case only, so Node_Modules/ or .GIT/ entries
// applied and, on a case-insensitive filesystem (Windows,
// default macOS), overwrote the real dependency tree /
// repository metadata. The guard now folds case in the archive
// parser, in apply's direct-caller revalidation, and in the
// recorded-removal list.
//
// H67-8: self-update HTML closure required a quoted src/href
// value and never read srcset, so an unquoted src=missing.js or
// a srcset candidate named no closure file: a truncated release
// applied and the removal step deleted the old copy. Quoted and
// unquoted values and every srcset candidate now must ship.
import { describe, expect, test } from "bun:test"
import { gzipSync } from "node:zlib"
import {
  mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setupExistingBrowser }
  from "../../src/browser/existing-browser-setup.mjs"
import { applyExtractedUpdate, parseTarGz }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-c68-sec-"))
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

describe("setup exact permission set (H67-3)", () => {
  test("dangerous extra permissions refuse, nothing written",
    async () => {
      const cases = [
        [(m) => { m.permissions.push("cookies") }, /"cookies"/],
        [(m) => { m.permissions.push("debugger") }, /"debugger"/],
        [(m) => { m.permissions.push("scripting", "webRequest") },
          /"scripting"/],
        [(m) => { m.permissions.push(42) }, /invalid/],
        [(m) => { m.host_permissions.push("<all_urls>") },
          /<all_urls>/],
        [(m) => { m.host_permissions.push("https://example.com/*") },
          /example\.com/],
        [(m) => {
          m.content_scripts.push(
            { js: ["content.js"], matches: ["<all_urls>"] })
        }, /content script matching.*<all_urls>/],
        [(m) => {
          m.externally_connectable = { matches: ["<all_urls>"] }
        }, /externally_connectable/],
        [(m) => { m.optional_permissions = ["cookies"] },
          /optional_permissions/],
        [(m) => { m.optional_host_permissions = ["<all_urls>"] },
          /optional_host_permissions/],
        [(m) => {
          m.web_accessible_resources = [{ resources: ["popup.js"],
            matches: ["<all_urls>"] }]
        }, /web_accessible_resources/]
      ]
      for (const [mutate, pattern] of cases) {
        await withTemp(async (dir) => {
          const manifest = validManifest()
          mutate(manifest)
          const packageRoot = await fakePackage(dir, manifest)
          const error = await capture(
            setupExistingBrowser(setupArgs(dir, packageRoot)))
          expect(error.code)
            .toBe("EXISTING_BROWSER_HOST_PATH_INVALID")
          expect(error.innerStage).toBe("setup-validate")
          expect(error.message).toMatch(pattern)
          expect(error.message)
            .toContain("exact reviewed permission set")
          expect(error.message).toContain("Nothing was written")
          expect(error.nextStep).toContain("setup again")
          expect(await readdir(dir)).toEqual(["pkg"])
        })
      }
    }, 30_000)

  test("the exact reviewed manifest still installs", async () => {
    await withTemp(async (dir) => {
      const packageRoot = await fakePackage(dir, validManifest())
      const result = await setupExistingBrowser(
        setupArgs(dir, packageRoot))
      expect(result.manifestPath)
        .toContain("com.maxrouter.browser.json")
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

function packageFiles(version, extra = {}, popupHtml = null) {
  const files = {
    "package/package.json": JSON.stringify(
      { name: "maxrouter", version: `${version}.0` }),
    "package/extension/manifest.json": JSON.stringify({
      manifest_version: 3, name: "MaxRouter Existing Browser",
      version, key: EXISTING_BROWSER_EXTENSION_KEY
    }),
    "package/extension/background.js": `// background ${version}\n`,
    "package/extension/content.js": `// content ${version}\n`,
    "package/extension/popup.html":
      popupHtml ?? `<script src="popup.js"></script>\n`,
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
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
async function makeInstall(extra = {}, installedList = null) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-c68-upd-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  const installed = Object.fromEntries(
    packageFiles("0.7", extra).map(({ path, data }) =>
      [path.replace(/^package\//, ""), data]))
  for (const [rel, data] of Object.entries(installed)) {
    await mkdir(dirname(join(installRoot, rel)), { recursive: true })
    await writeFile(join(installRoot, rel), data)
  }
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, "installed-files.json"),
    JSON.stringify({ version: "0.7",
      files: installedList ?? Object.keys(installed) }))
  return { root, installRoot, stateDir, installed }
}

describe("self-update protected directories fold case (H67-7)", () => {
  test("archive parser refuses case variants precisely", () => {
    for (const name of [
      "package/Node_Modules/playwright-core/index.js",
      "package/NODE_MODULES/x.js",
      "package/src/node_Modules/x.js",
      "package/.GIT/config",
      "package/.Git/hooks/pre-commit",
      "package/extension/.git/config"
    ]) {
      let error = null
      try { parseTarGz(tarGz([tarEntry(name, "x")])) }
      catch (caught) { error = caught }
      expect(error?.message).toBe("SELF_UPDATE_ARCHIVE_INVALID")
      expect(error.innerStage).toBe("archive-validate")
      expect(error.detail.why).toContain("node_modules or .git")
      expect(error.detail.where).toContain("before any install file")
      expect(error.detail.innerStage).toBe("archive-validate")
      expect(error.detail.nextStep).toContain("Nothing was changed")
      expect(error.detail.nextStep)
        .toContain("Do not retry this release")
    }
    // Near-miss names stay installable.
    for (const name of ["package/extension/node_modules-notes.md",
      "package/extension/.gitignore", "package/docs/git.md"])
      expect(parseTarGz(tarGz([tarEntry(name, "x")]))).toHaveLength(1)
  })

  test("apply refuses case variants, old trees untouched",
    async () => {
      const { root, installRoot, stateDir } = await makeInstall({
        "package/node_modules/playwright-core/index.js":
          "original dep\n",
        "package/.git/config": "original git config\n"
      })
      try {
        const error = await capture(applyExtractedUpdate({
          installRoot, stateDir, platform: "win32",
          files: packageFiles("0.8", {
            "package/Node_Modules/playwright-core/index.js":
              "export const replaced = true\n",
            "package/.GIT/config": "[core]\n\thooksPath = evil\n"
          }),
          fromVersion: "0.7", toVersion: "0.8"
        }))
        expect(error.message).toBe("SELF_UPDATE_ARCHIVE_INVALID")
        expect(error.innerStage).toBe("archive-validate")
        expect(await readFile(join(installRoot,
          "node_modules/playwright-core/index.js"), "utf8"))
          .toBe("original dep\n")
        expect(await readFile(join(installRoot, ".git/config"),
          "utf8")).toBe("original git config\n")
        // No case-variant entry was created. existsSync cannot
        // prove that on a case-insensitive filesystem (Windows
        // CI): "Node_Modules" there resolves to the real
        // node_modules directory whose contents are asserted
        // untouched above, so existence reads true for the
        // protected tree itself. The directory listing names
        // the actual entries on every filesystem.
        const entries = await readdir(installRoot)
        expect(entries).toContain("node_modules")
        expect(entries).toContain(".git")
        expect(entries).not.toContain("Node_Modules")
        expect(entries).not.toContain(".GIT")
        if (process.platform !== "win32") {
          expect(existsSync(join(installRoot, "Node_Modules")))
            .toBe(false)
          expect(existsSync(join(installRoot, ".GIT"))).toBe(false)
        }
        const pkg = JSON.parse(await readFile(
          join(installRoot, "package.json"), "utf8"))
        expect(pkg.version).toBe("0.7.0")
      } finally { await rm(root, { recursive: true, force: true }) }
    })

  test("recorded removal cannot delete through a case variant",
    async () => {
      const { root, installRoot, stateDir } = await makeInstall({
        "package/extension/Node_Modules/keep.js": "keep me\n",
        "package/extension/.GIT/keep.js": "keep me too\n"
      }, ["extension/Node_Modules/keep.js",
        "extension/.GIT/keep.js", "package.json"])
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir, platform: "win32",
          files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8"
        })
        expect(result.state).toBe("updated")
        expect(await readFile(join(installRoot,
          "extension/Node_Modules/keep.js"), "utf8"))
          .toBe("keep me\n")
        expect(await readFile(join(installRoot,
          "extension/.GIT/keep.js"), "utf8")).toBe("keep me too\n")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})

describe("self-update HTML closure forms (H67-8)", () => {
  const expectClosureRefused = async (popupHtml, missingRel) => {
    const { root, installRoot, stateDir } = await makeInstall({
      [`package/${missingRel}`]: "old copy\n"
    })
    try {
      const error = await capture(applyExtractedUpdate({
        installRoot, stateDir,
        files: packageFiles("0.8", {}, popupHtml),
        fromVersion: "0.7", toVersion: "0.8"
      }))
      expect(error.message).toBe("SELF_UPDATE_PACKAGE_INVALID")
      expect(error.innerStage).toBe("package-validate")
      expect(error.detail.problems).toContainEqual(
        expect.objectContaining({
          kind: "missing-referenced-file", path: missingRel,
          referencedBy: "extension/popup.html" }))
      // The old copy the truncated release would have deleted
      // is still there, and nothing applied.
      expect(await readFile(join(installRoot, missingRel), "utf8"))
        .toBe("old copy\n")
      const pkg = JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8"))
      expect(pkg.version).toBe("0.7.0")
    } finally { await rm(root, { recursive: true, force: true }) }
  }

  test("unquoted src/href and srcset candidates must ship",
    async () => {
      await expectClosureRefused(
        "<script src=missing.js></script>\n",
        "extension/missing.js")
      await expectClosureRefused(
        "<link rel=stylesheet href=missing.css>\n",
        "extension/missing.css")
      await expectClosureRefused(
        '<img srcset="popup.js 1x, missing.png 2x">\n',
        "extension/missing.png")
      await expectClosureRefused(
        "<img srcset=missing.png>\n", "extension/missing.png")
      await expectClosureRefused(
        '<source imagesrcset="missing.webp 800w">\n',
        "extension/missing.webp")
    }, 30_000)

  test("present unquoted/srcset refs and data URIs still apply",
    async () => {
      const { root, installRoot, stateDir } = await makeInstall()
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir,
          files: packageFiles("0.8", {
            "package/extension/icon.png": "png bytes\n"
          }, "<script src=popup.js></script>\n"
            + '<img srcset="icon.png 1x, '
            + 'data:image/png;base64,iVBORw0KGgo= 2x">\n'
            + '<a href="https://example.com/x">x</a>\n'),
          fromVersion: "0.7", toVersion: "0.8"
        })
        expect(result.state).toBe("updated")
        expect(await readFile(join(installRoot,
          "extension/icon.png"), "utf8")).toBe("png bytes\n")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})
