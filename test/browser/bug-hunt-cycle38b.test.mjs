// Bug-hunt cycle 38, fixer lane B regression (H37-5).
//
// Self-update closure validation missed parenthesized dynamic
// import specifiers: import(("./x.mjs")) and import(( "./x.mjs" ))
// matched none of the quoted/template/concatenation patterns, so
// a truncated release missing that module applied and bricked
// the install. Grouping parentheses (with comment trivia) around
// a dynamic import/require specifier are now part of the
// specifier grammar for quoted, template-literal and static
// string-concatenation forms; a package missing any of those
// modules refuses before any install file is touched, naming
// the exact missing path.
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

// Small complete package (cycle-27 fixture shape).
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
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle38b-"))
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
const missing = (name) => ({ kind: "missing-import",
  path: `src/browser/${name}`,
  referencedBy: "src/browser/runtime.mjs" })

describe("self-update parenthesized specifier closure (H37-5)", () => {
  test("every parenthesized form naming a missing module refuses",
    async () => {
      const error = await expectRefused(
        (files) => {
          files["package/src/browser/runtime.mjs"] = [
            'await import(("./missing-a.mjs"))',
            'await import(( "./missing-b.mjs" ))',
            'await import( /*c*/ ("./missing-c.mjs") )',
            'await import((/*c*/"./missing-d.mjs"))',
            'const req = require(("./missing-e.mjs"))',
            "await import((`./missing-f.mjs`))",
            'await import(("./missing-" + "g.mjs"))',
            'await import(("./missing-h") + ".mjs")',
            'await import("./missing-" + ("i.mjs"))',
            'await import((("./missing-j.mjs")))',
            'await import(("./missing-k.mjs"), {})',
            "await import((`./missing-dir-${name}.mjs`))",
            'await import(("./missing-" + "m") + ".mjs")',
            // Controls already handled before this fix: comment
            // trivia and a plain template-literal specifier.
            'await import(/*c*/"./missing-n.mjs")',
            "await import(`./missing-o.mjs`)",
            "export const kept = [req, name]"
          ].join("\n") + "\n"
        },
        ["missing-a.mjs", "missing-b.mjs", "missing-c.mjs",
          "missing-d.mjs", "missing-e.mjs", "missing-f.mjs",
          "missing-g.mjs", "missing-h.mjs", "missing-i.mjs",
          "missing-j.mjs", "missing-k.mjs",
          "missing-dir-*.mjs", "missing-m.mjs",
          "missing-n.mjs", "missing-o.mjs"].map(missing))
      // A parenthesized concatenation is judged whole, never as
      // its truncated first part.
      expect(error.detail.problems).not.toContainEqual(
        expect.objectContaining({ path: "src/browser/missing-h" }))
      expect(error.detail.problems).not.toContainEqual(
        expect.objectContaining({ path: "src/browser/missing-" }))
    })
  test("parenthesized forms naming present modules still apply",
    async () => {
      const oldFiles = packageFiles("0.7")
      const { root, installRoot, stateDir } =
        await makeInstall(oldFiles)
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir,
          files: packageFiles("0.8", (files) => {
            files["package/src/browser/runtime.mjs"] = [
              'await import(("./local-text.mjs"))',
              'await import(( "./bug-monitor.mjs" ))',
              'await import( /*c*/ ("./local-text.mjs") )',
              "await import((`./bug-monitor.mjs`))",
              'await import(("./local-" + "text.mjs"))',
              'await import(("./bug-monitor") + ".mjs")',
              'await import("./local-" + ("text.mjs"))',
              'const req = require(("./local-text.mjs"))',
              // A literal concatenated AFTER a plain require call
              // is outside the specifier, never part of it.
              'const label = require("./local-text.mjs") + ".json"',
              "export const kept = [req, label]"
            ].join("\n") + "\n"
          }),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
        expect(await readFile(join(installRoot,
          "src/browser/runtime.mjs"), "utf8"))
          .toContain("local-text")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
})
