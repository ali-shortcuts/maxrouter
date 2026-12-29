// Bug-hunt cycle 2, finding E1: the self-update required-files
// list was not the import closure, so a truncated/incomplete
// release applied "successfully", the removal step deleted the
// old copies of the missing files, and the extension/native host
// was bricked. These tests prove completeness is now derived
// from the package itself (entry points, shipped files list,
// manifest/HTML/CSS references, relative module imports) and
// verified, with non-empty/parseable checks, before any install
// file is replaced or removed.
import { describe, expect, test } from "bun:test"
import {
  lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

// A small but realistic package: entry points, a shipped-files
// list, manifest references (including an icon only the manifest
// names), popup references (including a script only the HTML
// names), and a transitive import chain the old fixed list did
// not cover (src/browser/local-text.mjs, runtime, dist).
function packageFiles(version, mutate = null) {
  const files = {
    "package/package.json": JSON.stringify({
      name: "maxrouter", version: `${version}.0`, type: "module",
      main: "./opencode.mjs",
      bin: { maxrouter: "./bin/maxrouter.mjs",
        "maxrouter-mcp": "./bin/maxrouter-mcp.mjs" },
      exports: { ".": { types: "./opencode.d.mts",
          default: "./opencode.mjs" },
        "./plugin": { types: "./dist/plugin.d.ts",
          default: "./dist/plugin.js" } },
      files: ["dist", "src", "extension", "opencode.mjs",
        "opencode.d.mts", "bin/maxrouter.mjs",
        "bin/maxrouter-mcp.mjs", "bin/maxrouter-native-host.mjs",
        "docs/QUICKSTART.md"]
    }),
    "package/opencode.mjs":
      'import "./src/browser/runtime.mjs"\n',
    "package/opencode.d.mts": "export declare const x: number\n",
    "package/dist/plugin.js": "export const plugin = true\n",
    "package/dist/plugin.d.ts": "export declare const plugin: boolean\n",
    "package/docs/QUICKSTART.md": "# Quickstart\n",
    "package/extension/manifest.json": JSON.stringify({
      manifest_version: 3, name: "MaxRouter Existing Browser",
      version, key: EXISTING_BROWSER_EXTENSION_KEY,
      background: { service_worker: "background.js" },
      action: { default_popup: "popup.html",
        default_icon: "icon.png" },
      icons: { 128: "icon.png" },
      content_scripts: [{ js: ["content.js"], css: ["content.css"],
        matches: ["https://duck.ai/*"] }]
    }),
    "package/extension/background.js": `// background ${version}\n`,
    "package/extension/content.js": `// content ${version}\n`,
    "package/extension/content.css": "/* content */\n",
    "package/extension/icon.png": "png-bytes",
    "package/extension/popup.html":
      '<link rel="stylesheet" href="update.css">'
      + '<script src="popup.js"></script>'
      + '<script src="update.js"></script>'
      + '<script src="popup-extra.js"></script>\n',
    "package/extension/popup.js": `// popup ${version}\n`,
    "package/extension/popup-extra.js": "// extra\n",
    "package/extension/update.js": `// update ${version}\n`,
    "package/extension/update.css": "/* update */\n",
    "package/bin/maxrouter-native-host.mjs":
      'import "../src/browser/self-update.mjs"\n'
      + 'import "../src/browser/existing-browser.mjs"\n',
    "package/bin/maxrouter.mjs":
      'import "../src/browser/runtime.mjs"\n',
    "package/bin/maxrouter-mcp.mjs":
      'import "../src/browser/runtime.mjs"\n',
    "package/src/browser/self-update.mjs":
      'import "./local-text.mjs"\nimport "./existing-browser.mjs"\n',
    "package/src/browser/existing-browser.mjs":
      'import "./profiles.mjs"\n',
    "package/src/browser/extension-popup.mjs":
      'import "./bug-monitor.mjs"\n',
    "package/src/browser/profiles.mjs":
      'import "./local-text.mjs"\n',
    "package/src/browser/bug-monitor.mjs": "// monitor\n",
    "package/src/browser/local-text.mjs": "// local text\n",
    "package/src/browser/runtime.mjs":
      'import "./local-text.mjs"\nimport "./bug-monitor.mjs"\n'
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-e1-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(installedFrom(oldFiles))) {
    const path = join(installRoot, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  // The previous update recorded every shipped file, so an
  // incomplete new archive would previously have turned each
  // missing file into a deletion of the old working copy.
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, "installed-files.json"),
    JSON.stringify({ version: "0.7",
      files: Object.keys(installedFrom(oldFiles)) }))
  return { root, installRoot, stateDir }
}
async function expectInstallUntouched(installRoot, stateDir, oldFiles) {
  for (const [rel, body] of Object.entries(installedFrom(oldFiles)))
    expect(await readFile(join(installRoot, rel)))
      .toEqual(Buffer.from(body))
  const state = JSON.parse(await readFile(
    join(stateDir, "installed-files.json"), "utf8"))
  expect(state.version).toBe("0.7")
  // No backup/state churn from a refused pre-apply validation.
  expect((await readdir(stateDir)).sort())
    .toEqual(["installed-files.json"])
}
async function expectRefused(mutate, expectedProblems) {
  const oldFiles = packageFiles("0.7")
  const { root, installRoot, stateDir } = await makeInstall(oldFiles)
  try {
    let error = null
    try {
      await applyExtractedUpdate({ installRoot, stateDir,
        files: packageFiles("0.8", mutate),
        fromVersion: "0.7", toVersion: "0.8" })
    } catch (caught) { error = caught }
    expect(error?.message).toBe("SELF_UPDATE_PACKAGE_INVALID")
    expect(error.detail.why).toContain("incomplete")
    expect(error.detail.where).toContain("before any install file")
    expect(error.detail.nextStep).toContain("Nothing was changed")
    for (const problem of expectedProblems)
      expect(error.detail.problems).toContainEqual(
        expect.objectContaining(problem))
    await expectInstallUntouched(installRoot, stateDir, oldFiles)
  } finally { await rm(root, { recursive: true, force: true }) }
}

describe("self-update package completeness (E1)", () => {
  test("a complete closure applies", async () => {
    const oldFiles = packageFiles("0.7")
    const { root, installRoot, stateDir } = await makeInstall(oldFiles)
    try {
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: packageFiles("0.8"),
        fromVersion: "0.7", toVersion: "0.8" })
      expect(result.state).toBe("updated")
      expect(await readFile(join(installRoot,
        "extension/background.js"), "utf8")).toContain("0.8")
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  test("missing transitive import refuses; old copy not deleted",
    async () => {
      // local-text.mjs was absent from the old fixed required
      // list although self-update/profiles/runtime import it.
      await expectRefused(
        (files) => { delete files["package/src/browser/local-text.mjs"] },
        [{ kind: "missing-import",
            path: "src/browser/local-text.mjs",
            referencedBy: "src/browser/self-update.mjs" }])
    })
  test("missing entry point and shipped path refuse", async () => {
    await expectRefused(
      (files) => {
        delete files["package/dist/plugin.js"]
        delete files["package/docs/QUICKSTART.md"]
      },
      [{ kind: "missing-entry-point", path: "dist/plugin.js",
          referencedBy: "package.json" },
       { kind: "missing-shipped-path", path: "docs/QUICKSTART.md",
          referencedBy: "package.json files" }])
  })
  test("missing manifest-only and HTML-only references refuse",
    async () => {
      await expectRefused(
        (files) => {
          delete files["package/extension/icon.png"]
          delete files["package/extension/content.css"]
          delete files["package/extension/popup-extra.js"]
        },
        [{ kind: "missing-manifest-reference",
            path: "extension/icon.png",
            referencedBy: "extension/manifest.json" },
         { kind: "missing-manifest-reference",
            path: "extension/content.css",
            referencedBy: "extension/manifest.json" },
         { kind: "missing-referenced-file",
            path: "extension/popup-extra.js",
            referencedBy: "extension/popup.html" }])
    })
  test("empty referenced/code files refuse", async () => {
    await expectRefused(
      (files) => {
        files["package/src/browser/runtime.mjs"] = ""
        files["package/extension/icon.png"] = ""
      },
      [{ kind: "empty-file", path: "src/browser/runtime.mjs" },
       { kind: "empty-file", path: "extension/icon.png" }])
  })
  test("unparseable JSON and truncated classic script refuse",
    async () => {
      await expectRefused(
        (files) => {
          files["package/src/browser/config.json"] = "{ truncated"
          files["package/extension/background.js"] =
            "function start() { if (ready) {"
        },
        [{ kind: "unparseable-json",
            path: "src/browser/config.json" },
         { kind: "unparseable-script",
            path: "extension/background.js" }])
    })
  test("import escaping the package refuses", async () => {
    await expectRefused(
      (files) => {
        files["package/src/browser/runtime.mjs"] =
          'import "../../../outside.mjs"\n'
      },
      [{ kind: "missing-import",
          referencedBy: "src/browser/runtime.mjs" }])
  })
})

// The real shipped tree must satisfy its own closure check, or
// every genuine release would refuse. Skipped only when dist/
// has not been built in this checkout (prepack builds it).
const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
describe("self-update closure of the real tree (E1)", () => {
  test.skipIf(!existsSync(join(repoRoot, "dist/plugin.js")))(
    "every shipped file's references resolve in the archive",
    async () => {
      const pkg = JSON.parse(await readFile(
        join(repoRoot, "package.json"), "utf8"))
      const version = pkg.version.split(".").slice(0, 2).join(".")
      const rels = new Set(["package.json"])
      const walk = async (rel) => {
        const info = await lstat(join(repoRoot, rel))
        if (!info.isDirectory()) { rels.add(rel); return }
        for (const entry of await readdir(join(repoRoot, rel)))
          await walk(`${rel}/${entry}`)
      }
      for (const entry of pkg.files) {
        if (entry.startsWith("!") || entry.includes("*")) continue
        if (existsSync(join(repoRoot, entry))) await walk(entry)
      }
      const files = []
      for (const rel of rels)
        files.push({ path: `package/${rel}`,
          data: await readFile(join(repoRoot, rel)) })
      // The prepare guard ships through the files allowlist, so
      // the closure archive must carry it (and, via the shipped
      // list check, refuse a release that drops it).
      expect(files.map((file) => file.path))
        .toContain("package/scripts/prepare.mjs")
      const root = await mkdtemp(join(tmpdir(), "maxrouter-e1-real-"))
      const installRoot = join(root, "install")
      await mkdir(join(installRoot, "extension"),
        { recursive: true })
      // A self-update applies over a proven existing install,
      // never into an empty folder: the apply path reads both
      // identity halves (package.json and extension/manifest.json
      // versions, extension key) for the downgrade floor and
      // compares the downloaded manifest permissions against the
      // installed baseline, refusing SELF_UPDATE_INSTALL_INVALID
      // when either half is absent. Seed that prior install at
      // 0.1 with the real manifest's key and permission set, so
      // this exercises the genuine upgrade path instead of a
      // fresh-install shape the updater must refuse.
      const manifest = JSON.parse(await readFile(
        join(repoRoot, "extension/manifest.json"), "utf8"))
      await writeFile(join(installRoot, "package.json"),
        JSON.stringify({ name: "maxrouter", version: "0.1.0" }))
      await writeFile(join(installRoot, "extension/manifest.json"),
        JSON.stringify({ ...manifest, version: "0.1" }))
      try {
        const result = await applyExtractedUpdate({
          installRoot,
          stateDir: join(root, "state"), files,
          fromVersion: "0.1", toVersion: version })
        expect(result.state).toBe("updated")
        // Every archive file landed: the two seeded identity
        // halves were replaced, the rest were added, and the
        // closure-complete archive removed nothing.
        expect(result.filesReplaced).toBe(2)
        expect(result.filesAdded).toBe(files.length - 2)
        expect(result.filesRemoved).toBe(0)
        expect(await readFile(join(installRoot,
          "scripts/prepare.mjs")))
          .toEqual(await readFile(join(repoRoot,
            "scripts/prepare.mjs")))
        expect(JSON.parse(await readFile(join(installRoot,
          "extension/manifest.json"), "utf8")).version)
          .toBe(version)
      } finally { await rm(root, { recursive: true, force: true }) }
      // Whole shipped-tree walk + read + apply (125 files,
      // 6.1MB before dist): same scan class as the 120s
      // legacy-purge/skip-budget budgets; skipped without
      // dist/plugin.js, so no local timing exists here.
    }, 120000)
})
