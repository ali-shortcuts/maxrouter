// Bug-hunt cycle 52, fixer lane D regression (H51-7).
//
// Self-update package closure never matched require.resolve /
// import.meta.resolve calls, so a truncated release whose code
// resolved a missing shipped module applied "successfully" and
// the removal step deleted the old copy, bricking the host on
// its next start. Static string resolve forms must now resolve
// inside the archive (aliases included); dynamic or otherwise
// unprovable forms refuse the whole package before any install
// file is touched, with exact why/where/innerStage/nextStep and
// the exact problem named. The old install stays byte-for-byte
// intact, including the file the truncated release omitted.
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
import { BUG_INNER_STAGES, sanitizeBugEvent }
  from "../../src/browser/bug-monitor.mjs"

// Small complete package (cycle-46 fixture shape), plus a
// resolve target only a resolve call names.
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
      imports: { "#local": "./src/browser/local-text.mjs" },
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
    "package/src/browser/resolve-target.mjs":
      "// resolve target\n",
    "package/src/browser/runtime.mjs":
      'import "./local-text.mjs"\nimport "./bug-monitor.mjs"\n'
      + 'export const target = import.meta.resolve('
      + '"./resolve-target.mjs")\n'
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle52-"))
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
    // The old install is byte-for-byte untouched, resolve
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
  } finally { await rm(root, { recursive: true, force: true }) }
}

const MISSING = { kind: "missing-resolve-target",
  path: "src/browser/resolve-target.mjs",
  referencedBy: "src/browser/runtime.mjs" }
const dropTarget = (files) => {
  delete files["package/src/browser/resolve-target.mjs"]
}
const unprovable = (form) => ({
  kind: "unprovable-resolve-specifier", path: form,
  referencedBy: "src/browser/runtime.mjs" })

describe("self-update resolve closure (H51-7)", () => {
  test("missing import.meta.resolve target refuses, old kept",
    async () => {
      await expectRefused(dropTarget, [MISSING])
    }, 30_000)
  test("missing require.resolve target refuses, old kept",
    async () => {
      await expectRefused((files) => {
        dropTarget(files)
        withRuntime(
          'export const t = require.resolve('
          + '"./resolve-target.mjs")\n')(files)
      }, [MISSING])
    }, 30_000)
  test("static forms with present target apply", async () => {
    const forms = [
      'export const t = require.resolve("./resolve-target.mjs")\n',
      "export const t = require.resolve('./resolve-target.mjs')\n",
      'export const t = import.meta.resolve(`./resolve-target.mjs`)\n',
      'export const t = require.resolve("./resolve-" + "target.mjs")\n',
      'export const t = require.resolve(("./resolve-target.mjs"))\n',
      'export const t = require /* c */ . /* c */ resolve'
        + ' /* c */ ("./resolve-target.mjs")\n',
      'export const t = require["resolve"]("./resolve-target.mjs")\n',
      'export const t = import.meta?.resolve?.('
        + '"./resolve-target.mjs")\n',
      'export const t = require.resolve("./resolve-target")\n',
      'export const t = require.resolve("node:fs")\n',
      'export const t = import.meta.resolve("maxrouter/plugin")\n',
      'export const t = import.meta.resolve("#local")\n',
      'import { createRequire } from "node:module"\n'
        + 'const req = createRequire(import.meta.url)\n'
        + 'export const t = req.resolve("./resolve-target.mjs")\n',
      'import { createRequire as makeRequire } from "node:module"\n'
        + 'const req = makeRequire(import.meta.url)\n'
        + 'export const t = req("./resolve-target.mjs")\n',
      'const meta = import.meta\n'
        + 'export const t = meta.resolve("./resolve-target.mjs")\n',
      'const { resolve } = import.meta\n'
        + 'export const t = resolve("./resolve-target.mjs")\n',
      'const rr = require.resolve\n'
        + 'export const t = rr("./resolve-target.mjs")\n',
      'export const t = require.resolve.paths('
        + '"./resolve-target.mjs")\n'
    ]
    for (const form of forms)
      await expectApplied(withRuntime(form))
    // Directory target through its package.json main.
    await expectApplied((files) => {
      withRuntime(
        'export const t = require.resolve("./resolve-dir")\n')(files)
      files["package/src/browser/resolve-dir/package.json"] =
        JSON.stringify({ main: "./entry.mjs" })
      files["package/src/browser/resolve-dir/entry.mjs"] =
        "// entry\n"
    })
  }, 60_000)
  test("missing target through alias/concat/template refuses",
    async () => {
      const forms = [
        'import { createRequire } from "node:module"\n'
          + 'const req = createRequire(import.meta.url)\n'
          + 'export const t = req.resolve("./resolve-target.mjs")\n',
        'export const t = require.resolve("./resolve-"'
          + ' + "target.mjs")\n',
        'export const t = import.meta.resolve('
          + '`./resolve-target.mjs`)\n',
        'const { resolve: rr } = require\n'
          + 'export const t = rr("./resolve-target.mjs")\n'
      ]
      for (const form of forms)
        await expectRefused((files) => {
          dropTarget(files); withRuntime(form)(files)
        }, [MISSING])
      await expectRefused(withRuntime(
        'export const t = import.meta.resolve('
        + '"maxrouter/not-exported")\n'),
        [{ kind: "missing-resolve-target",
          path: "maxrouter/not-exported",
          referencedBy: "src/browser/runtime.mjs" }])
      await expectRefused(withRuntime(
        'export const t = import.meta.resolve("#missing")\n'),
        [{ kind: "missing-resolve-target", path: "#missing",
          referencedBy: "src/browser/runtime.mjs" }])
    }, 60_000)
  test("dynamic/unprovable resolve forms refuse fail-closed",
    async () => {
      const cases = [
        ['export const t = require.resolve(name)\n',
          unprovable("require.resolve")],
        ['export const t = import.meta.resolve(name)\n',
          unprovable("import.meta.resolve")],
        ['export const t = require.resolve("./" + name)\n',
          unprovable("require.resolve")],
        ['export const t = require.resolve(pick())\n',
          unprovable("require.resolve")],
        ['export const t = require.resolve(flag ? "./a.mjs"'
          + ' : "./b.mjs")\n', unprovable("require.resolve")],
        ['export const t = import.meta.resolve(`node:${name}`)\n',
          unprovable("import.meta.resolve")],
        ['export const t = require.resolve("./local-text.mjs",'
          + ' { paths: ["/elsewhere"] })\n',
          unprovable("require.resolve")],
        ['export const t = import.meta.resolve("./local-text.mjs",'
          + ' parentUrl)\n', unprovable("import.meta.resolve")],
        ['export const t = require.resolve("/etc/passwd")\n',
          unprovable("require.resolve")],
        ['export const t = import.meta.resolve('
          + '"file:///etc/passwd")\n',
          unprovable("import.meta.resolve")],
        ['export const t = require.resolve("")\n',
          unprovable("require.resolve")],
        ['export const t = typeof require.resolve\n',
          unprovable("require.resolve")],
        ['export const holder = { fn: import.meta.resolve }\n',
          unprovable("import.meta.resolve")],
        ['import { createRequire } from "node:module"\n'
          + 'const req = createRequire(import.meta.url)\n'
          + 'export const t = req.resolve(name)\n',
          unprovable("req.resolve")],
        ['const rr = import.meta.resolve\n'
          + 'export const t = rr(name)\n', unprovable("rr")]
      ]
      for (const [form, problem] of cases)
        await expectRefused(withRuntime(form), [problem])
      // Interpolated template whose static directory is absent.
      await expectRefused(withRuntime(
        'export const t = import.meta.resolve('
        + '`./missing-dir/${name}.mjs`)\n'),
        [{ kind: "missing-resolve-target",
          path: "src/browser/missing-dir/*.mjs",
          referencedBy: "src/browser/runtime.mjs" }])
    }, 60_000)
  test("real shipped self-update source passes its own scan",
    async () => {
      const real = await readFile(new URL(
        "../../src/browser/self-update.mjs", import.meta.url),
        "utf8")
      await expectApplied((files) => {
        files["package/src/browser/self-update.mjs"] = real
      })
    }, 30_000)
  test("monitor names package-validate and complete-release step",
    () => {
      expect(BUG_INNER_STAGES).toContain("package-validate")
      for (const extra of [{}, { innerStage: "package-validate" }]) {
        const event = sanitizeBugEvent({
          site: "arena", operation: "chat", stage: "chat-turn",
          outcome: "failed",
          error: Object.assign(
            new Error("SELF_UPDATE_PACKAGE_INVALID"), extra),
          retry: { dispatched: false } })
        expect(event.detail.innerStage).toBe("package-validate")
        expect(event.detail.cause).toBe("update-failed")
        expect(event.detail.nextAction)
          .toBe("wait-for-complete-release")
      }
    })
})
