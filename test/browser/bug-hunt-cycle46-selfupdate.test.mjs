// Bug-hunt cycle 46, fixer lane A regression (H45-1).
//
// Self-update package identity validation was guarded by
// truthiness: a package.json or extension/manifest.json whose
// JSON parsed to a falsy value (null, false, 0, "") skipped the
// identity check entirely, and also skipped that file's
// entry-point / shipped-files / manifest-reference closure, so a
// truncated release applied over the working install and the
// removal step deleted the old copies of the missing files.
// Non-object JSON (array, string, number, true) and missing or
// wrong identity fields must fail closed the same way, before
// any install file is touched, naming the exact file and field
// in the refusal detail (why/where/next step plus problems).
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

// Small complete package (cycle-38 fixture shape).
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
      files: ["dist", "src", "extension", "examples",
        "integrations/deepseek-harness", "opencode.mjs",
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
    "package/examples/harness.mjs": "// harness example\n",
    "package/examples/smoke.mjs": "// smoke example\n",
    "package/integrations/deepseek-harness/index.ts":
      'import "./bridge.ts"\nexport const name = "adapter"\n',
    "package/integrations/deepseek-harness/bridge.ts":
      "export const bridge = true\n",
    "package/integrations/deepseek-harness/README.md":
      "# DeepSeek Harness adapter\n",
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
      + '<script src="update.js"></script>\n',
    "package/extension/popup.js": `// popup ${version}\n`,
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
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle46-"))
  const installRoot = join(root, "install")
  const stateDir = join(root, "state", "updates")
  for (const [rel, body] of Object.entries(installedFrom(oldFiles))) {
    const path = join(installRoot, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, "installed-files.json"),
    JSON.stringify({ version: "0.7",
      files: Object.keys(installedFrom(oldFiles)) }))
  return { root, installRoot, stateDir }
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
    expect(error.detail.problemCount)
      .toBe(error.detail.problems.length)
    for (const problem of expectedProblems)
      expect(error.detail.problems).toContainEqual(
        expect.objectContaining(problem))
    // The old install is byte-for-byte untouched.
    for (const [rel, body] of Object.entries(installedFrom(oldFiles)))
      expect(await readFile(join(installRoot, rel)))
        .toEqual(Buffer.from(body))
    const state = JSON.parse(await readFile(
      join(stateDir, "installed-files.json"), "utf8"))
    expect(state.version).toBe("0.7")
    expect((await readdir(stateDir)).sort())
      .toEqual(["installed-files.json"])
    return error
  } finally { await rm(root, { recursive: true, force: true }) }
}

const NON_OBJECT_JSON = ["null", "false", "0", '""', "[]",
  '"maxrouter"', "42", "true"]

describe("self-update identity JSON shape (H45-1)", () => {
  test("non-object package.json refuses, truncated files kept",
    async () => {
      for (const body of NON_OBJECT_JSON)
        await expectRefused(
          (files) => {
            files["package/package.json"] = body
            // Only package.json entry/files closure names these;
            // a falsy package.json used to skip that closure and
            // apply, deleting the old copies as "dropped".
            delete files["package/dist/plugin.js"]
            delete files["package/dist/plugin.d.ts"]
            delete files["package/docs/QUICKSTART.md"]
          },
          [{ kind: "identity-json-not-object",
            path: "package.json" }])
    }, 30_000)
  test("non-object manifest.json refuses, truncated files kept",
    async () => {
      for (const body of NON_OBJECT_JSON)
        await expectRefused(
          (files) => {
            files["package/extension/manifest.json"] = body
            // Only the manifest references these files.
            delete files["package/extension/icon.png"]
            delete files["package/extension/content.css"]
          },
          [{ kind: "identity-json-not-object",
            path: "extension/manifest.json" }])
    }, 30_000)
  test("both identity files falsy refuses naming both",
    async () => {
      await expectRefused(
        (files) => {
          files["package/package.json"] = "null"
          files["package/extension/manifest.json"] = "false"
        },
        [{ kind: "identity-json-not-object",
          path: "package.json" },
        { kind: "identity-json-not-object",
          path: "extension/manifest.json" }])
    }, 30_000)
  test("missing or wrong identity fields refuse per field",
    async () => {
      const cases = [
        [(files) => {
          files["package/package.json"] = "{}"
        }, [{ kind: "identity-field-mismatch",
          path: "package.json", referencedBy: "name" },
        { kind: "identity-field-mismatch",
          path: "package.json", referencedBy: "version" }]],
        [(files) => {
          const pkg = JSON.parse(files["package/package.json"])
          pkg.name = "not-maxrouter"
          files["package/package.json"] = JSON.stringify(pkg)
        }, [{ kind: "identity-field-mismatch",
          path: "package.json", referencedBy: "name" }]],
        [(files) => {
          const pkg = JSON.parse(files["package/package.json"])
          delete pkg.version
          files["package/package.json"] = JSON.stringify(pkg)
        }, [{ kind: "identity-field-mismatch",
          path: "package.json", referencedBy: "version" }]],
        [(files) => {
          files["package/extension/manifest.json"] = "{}"
        }, [{ kind: "identity-field-mismatch",
          path: "extension/manifest.json",
          referencedBy: "version" },
        { kind: "identity-field-mismatch",
          path: "extension/manifest.json", referencedBy: "key" },
        { kind: "identity-field-mismatch",
          path: "extension/manifest.json",
          referencedBy: "manifest_version" }]],
        [(files) => {
          const manifest = JSON.parse(
            files["package/extension/manifest.json"])
          delete manifest.key
          files["package/extension/manifest.json"] =
            JSON.stringify(manifest)
        }, [{ kind: "identity-field-mismatch",
          path: "extension/manifest.json", referencedBy: "key" }]],
        [(files) => {
          const manifest = JSON.parse(
            files["package/extension/manifest.json"])
          manifest.manifest_version = 2
          files["package/extension/manifest.json"] =
            JSON.stringify(manifest)
        }, [{ kind: "identity-field-mismatch",
          path: "extension/manifest.json",
          referencedBy: "manifest_version" }]]
      ]
      for (const [mutate, problems] of cases)
        await expectRefused(mutate, problems)
    }, 30_000)
  test("unparseable identity JSON refuses with exact file",
    async () => {
      await expectRefused(
        (files) => { files["package/package.json"] = "{" },
        [{ kind: "unparseable-json", path: "package.json" }])
      await expectRefused(
        (files) => {
          files["package/extension/manifest.json"] = ""
        },
        [{ kind: "unparseable-json",
          path: "extension/manifest.json" }])
    }, 30_000)
  test("valid identity package still applies", async () => {
    const oldFiles = packageFiles("0.7")
    const { root, installRoot, stateDir } =
      await makeInstall(oldFiles)
    try {
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: packageFiles("0.8"),
        fromVersion: "0.7", toVersion: "0.8" })
      expect(result.state).toBe("updated")
      const pkg = JSON.parse(await readFile(
        join(installRoot, "package.json"), "utf8"))
      expect(pkg.version).toBe("0.8.0")
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
})
