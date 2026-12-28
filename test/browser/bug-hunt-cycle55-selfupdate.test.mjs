// Bug-hunt cycle 55, fixer lane regression (H54-3).
//
// Self-update package closure had two bypasses: grouping
// parentheses around a resolve base ((require).resolve(...),
// (import.meta).resolve(...)) matched no pattern, and a
// hash-prefixed package-imports specifier (import "#target")
// was never judged at all. A truncated release missing the
// named module applied "successfully" and the removal step
// deleted the old copy, bricking the host on its next start.
// Grouped bases/members/aliases are now judged like the plain
// forms, hash specifiers resolve through the package.json
// imports map (exact, pattern and conditional entries), and
// unprovable parenthesized forms refuse fail-closed before
// any install file is touched, with exact
// why/where/innerStage/nextStep and the exact problem named.
// The old install stays byte-for-byte intact, including the
// file the truncated release omitted. Also: recorded root
// .d.mts type entries are removable shipped paths, so a
// release dropping one removes the old copy instead of
// leaving it beside the new entry points.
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

// Small complete package (cycle-52 fixture shape), plus a
// target only a grouped resolve call or a hash specifier
// names, and root type entries.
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
      imports: { "#local": "./src/browser/local-text.mjs",
        "#target": "./src/browser/resolve-target.mjs",
        "#dir/*": "./src/browser/*" },
      files: ["dist", "src", "extension", "examples",
        "integrations/deepseek-harness", "opencode.mjs",
        "opencode.d.mts", "opencode2.d.mts", "index.d.mts",
        "bin/maxrouter.mjs",
        "bin/maxrouter-mcp.mjs", "bin/maxrouter-native-host.mjs",
        "docs/QUICKSTART.md"]
    }),
    "package/opencode.mjs":
      'import "./src/browser/runtime.mjs"\n',
    "package/opencode.d.mts": "export declare const x: number\n",
    "package/opencode2.d.mts": "export declare const y: number\n",
    "package/index.d.mts": "export declare const z: number\n",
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
    "package/src/browser/resolve-target.mjs":
      "// resolve target\n",
    "package/src/browser/runtime.mjs":
      'import "./local-text.mjs"\nimport "./bug-monitor.mjs"\n'
      + 'export const target = (import.meta).resolve('
      + '"./resolve-target.mjs")\n'
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle55-"))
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
const withRuntime = (source) => (files) => {
  files["package/src/browser/runtime.mjs"] = source
}
const dropTarget = (files) => {
  delete files["package/src/browser/resolve-target.mjs"]
}
const withImports = (imports) => (files) => {
  const pkg = JSON.parse(files["package/package.json"])
  pkg.imports = imports
  files["package/package.json"] = JSON.stringify(pkg)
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
    expect(error.innerStage).toBe("package-validate")
    expect(error.detail.why).toContain("incomplete")
    expect(error.detail.where).toContain("before any install file")
    expect(error.detail.innerStage).toBe("package-validate")
    expect(error.detail.nextStep).toContain("Nothing was changed")
    expect(error.detail.nextStep)
      .toContain("Do not retry this release")
    for (const problem of expectedProblems)
      expect(error.detail.problems).toContainEqual(
        expect.objectContaining(problem))
    // The old install is byte-for-byte untouched, the omitted
    // target included, and no backup/removal state was made.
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
async function expectApplied(mutate) {
  const oldFiles = packageFiles("0.7")
  const { root, installRoot, stateDir } = await makeInstall(oldFiles)
  try {
    const result = await applyExtractedUpdate({
      installRoot, stateDir, files: packageFiles("0.8", mutate),
      fromVersion: "0.7", toVersion: "0.8" })
    expect(result.state).toBe("updated")
    const pkg = JSON.parse(await readFile(
      join(installRoot, "package.json"), "utf8"))
    expect(pkg.version).toBe("0.8.0")
    return { installRoot, stateDir, result }
  } finally { await rm(root, { recursive: true, force: true }) }
}

const MISSING_RESOLVE = { kind: "missing-resolve-target",
  path: "src/browser/resolve-target.mjs",
  referencedBy: "src/browser/runtime.mjs" }
const MISSING_IMPORT = { kind: "missing-import",
  path: "src/browser/resolve-target.mjs",
  referencedBy: "src/browser/runtime.mjs" }
const unprovable = (form) => ({
  kind: "unprovable-resolve-specifier", path: form,
  referencedBy: "src/browser/runtime.mjs" })

describe("self-update grouped resolve + hash imports (H54-3)", () => {
  test("grouped resolve base, missing target refuses, old kept",
    async () => {
      const forms = [
        'export const t = (require).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (import.meta).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = ((import.meta)).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = ( require /* c */ ).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (module.require).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (module).require.resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (require)?.resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (require)["resolve"]('
          + '"./resolve-target.mjs")\n',
        'export const t = (0, require).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (require.resolve)('
          + '"./resolve-target.mjs")\n',
        'export const t = ((import.meta.resolve))('
          + '"./resolve-target.mjs")\n',
        'export const t = ((require).resolve)('
          + '"./resolve-target.mjs")\n',
        'const req = (require)\n'
          + 'export const t = req.resolve('
          + '"./resolve-target.mjs")\n',
        'const meta = (import.meta)\n'
          + 'export const t = meta.resolve('
          + '"./resolve-target.mjs")\n',
        'const rr = (require).resolve\n'
          + 'export const t = rr("./resolve-target.mjs")\n',
        'const rr = (require.resolve)\n'
          + 'export const t = rr("./resolve-target.mjs")\n',
        'const { resolve } = (import.meta)\n'
          + 'export const t = resolve("./resolve-target.mjs")\n',
        'import { createRequire } from "node:module"\n'
          + 'const req = (createRequire)(import.meta.url)\n'
          + 'export const t = req.resolve('
          + '"./resolve-target.mjs")\n',
        'const rr = require.resolve\n'
          + 'export const t = (rr)("./resolve-target.mjs")\n',
        'import { createRequire } from "node:module"\n'
          + 'const req = createRequire(import.meta.url)\n'
          + 'export const t = (req)("./resolve-target.mjs")\n',
        'export const t = (require)("./resolve-target.mjs")\n'
      ]
      for (const form of forms)
        await expectRefused((files) => {
          dropTarget(files); withRuntime(form)(files)
        }, [MISSING_RESOLVE])
    }, 120_000)
  test("grouped resolve forms with present target apply",
    async () => {
      const forms = [
        'export const t = (require).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = ((import.meta)).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (require.resolve)('
          + '"./resolve-target.mjs")\n',
        'export const t = ((require).resolve)('
          + '"./resolve-target.mjs")\n',
        'export const t = (0, import.meta).resolve('
          + '"./resolve-target.mjs")\n',
        'const rr = (import.meta.resolve)\n'
          + 'export const t = (rr)("./resolve-target.mjs")\n',
        'const meta = (import.meta)\n'
          + 'export const t = (meta).resolve('
          + '"./resolve-target.mjs")\n',
        'export const t = (require)("./resolve-target.mjs")\n',
        'export const u = (import.meta).url\n'
          + 'export const t = require.resolve('
          + '"./resolve-target.mjs")\n',
        'export const u = (() => import.meta.url)()\n'
          + 'export const t = require.resolve('
          + '"./resolve-target.mjs")\n'
      ]
      for (const form of forms)
        await expectApplied(withRuntime(form))
    }, 120_000)
  test("unprovable parenthesized resolve forms refuse",
    async () => {
      const cases = [
        ['export const t = (flag ? require : fallback).resolve('
          + '"./resolve-target.mjs")\n',
          unprovable("require.resolve")],
        ['export const t = (require || fallback).resolve('
          + '"./resolve-target.mjs")\n',
          unprovable("require.resolve")],
        ['export const t = (rr = import.meta.resolve)('
          + '"./resolve-target.mjs")\n',
          unprovable("import.meta.resolve")],
        ['export const t = (require).resolve(name)\n',
          unprovable("require.resolve")],
        ['export const t = (import.meta).resolve(name)\n',
          unprovable("import.meta.resolve")],
        ['export const t = (flag ? module : fallback)'
          + '.require.resolve("./resolve-target.mjs")\n',
          unprovable("module.require.resolve")]
      ]
      for (const [form, problem] of cases)
        await expectRefused(withRuntime(form), [problem])
    }, 60_000)
  test("hash imports specifier, missing target refuses",
    async () => {
      const forms = [
        'import "#target"\n',
        'import"#target"\n',
        'import value from "#target"\n',
        'export * from "#target"\n',
        'export const t = import("#target")\n',
        'export const t = require("#target")\n',
        'export const t = import(("#target"))\n',
        'export const t = import("#tar" + "get")\n',
        'export const t = import(`#target`)\n',
        'import "#dir/resolve-target.mjs"\n'
      ]
      for (const form of forms)
        await expectRefused((files) => {
          dropTarget(files); withRuntime(form)(files)
        }, [MISSING_IMPORT])
      // No imports-map entry at all.
      await expectRefused(withRuntime('import "#missing"\n'),
        [{ kind: "missing-import", path: "#missing",
          referencedBy: "src/browser/runtime.mjs" }])
      // Interpolated hash template with no provable bound.
      await expectRefused(withRuntime(
        'export const t = import(`#missing-dir/${name}.mjs`)\n'),
        [{ kind: "missing-import",
          path: "#missing-dir/${name}.mjs",
          referencedBy: "src/browser/runtime.mjs" }])
      // Imports-map target missing even when unused.
      await expectRefused((files) => {
        dropTarget(files)
        withRuntime("// plain runtime\n")(files)
      }, [{ kind: "missing-entry-point",
        path: "src/browser/resolve-target.mjs",
        referencedBy: "package.json" }])
    }, 120_000)
  test("hash imports forms with present target apply", async () => {
    const forms = [
      'import "#target"\n',
      'import value from "#target"\n',
      'export * from "#target"\n',
      'export const t = import("#target")\n',
      'export const t = require("#target")\n',
      'export const t = import("#tar" + "get")\n',
      'export const t = import(`#target`)\n',
      'import "#dir/resolve-target.mjs"\n',
      'export const t = import(`#dir/${name}.mjs`)\n',
      'export const t = import.meta.resolve("#target")\n',
      'export const t = (import.meta).resolve('
        + '"#dir/resolve-target.mjs")\n'
    ]
    for (const form of forms)
      await expectApplied(withRuntime(form))
    // Conditional imports entry, every branch shipped.
    await expectApplied((files) => {
      withImports({ "#target": {
        node: "./src/browser/resolve-target.mjs",
        default: "./src/browser/local-text.mjs" } })(files)
      withRuntime('import "#target"\n')(files)
    })
  }, 120_000)
  test("dropped root .d.mts is removed, user file kept",
    async () => {
      const oldFiles = packageFiles("0.7")
      const { root, installRoot, stateDir } =
        await makeInstall(oldFiles)
      try {
        await writeFile(join(installRoot, "notes.txt"),
          "user notes\n")
        const statePath = join(stateDir, "installed-files.json")
        const state = JSON.parse(await readFile(statePath, "utf8"))
        state.files.push("notes.txt")
        await writeFile(statePath, JSON.stringify(state))
        const result = await applyExtractedUpdate({
          installRoot, stateDir,
          files: packageFiles("0.8", (files) => {
            delete files["package/index.d.mts"]
            delete files["package/opencode2.d.mts"]
            const pkg = JSON.parse(files["package/package.json"])
            pkg.files = pkg.files.filter((entry) =>
              entry !== "index.d.mts"
              && entry !== "opencode2.d.mts")
            files["package/package.json"] = JSON.stringify(pkg)
          }),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
        expect(result.filesRemoved).toBe(2)
        const rootEntries = await readdir(installRoot)
        expect(rootEntries).not.toContain("index.d.mts")
        expect(rootEntries).not.toContain("opencode2.d.mts")
        expect(rootEntries).toContain("opencode.d.mts")
        expect(await readFile(join(installRoot, "notes.txt"),
          "utf8")).toBe("user notes\n")
      } finally { await rm(root, { recursive: true, force: true }) }
    }, 30_000)
  test("real shipped self-update source passes its own scan",
    async () => {
      const real = await readFile(new URL(
        "../../src/browser/self-update.mjs", import.meta.url),
        "utf8")
      await expectApplied((files) => {
        files["package/src/browser/self-update.mjs"] = real
      })
    }, 30_000)
})
