// Bug-hunt cycle 6, findings A5 and A19.
//
// A19: self-update package validation parsed shipped JSON and
// classic scripts but never .mjs modules, so a release with a
// truncated/corrupt .mjs (for example the native host) passed
// validation, replaced the working install, and bricked it.
// These tests prove every shipped module now parses as a module
// before anything is replaced, that genuine module syntax
// (hashbang, import.meta, top-level await) still applies, and
// that a refusal leaves the old install and update state
// byte-for-byte untouched.
//
// A5: canonicalArenaModelLabel dropped variant suffix words
// after the ID-shaped token ("GPT-5 Mini" canonicalized to
// "GPT-5"), so distinct variants collided and a Mini row
// satisfied a selection for the base model. The label now keeps
// the ID token plus every following token, dropping only the
// vendor prefix before it (all three copies of the logic in
// arena-driver.mjs).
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
import { canonicalArenaModelLabel, arenaLabelMatches }
  from "../../src/browser/arena-driver.mjs"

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
        "bin/maxrouter-mcp.mjs", "bin/maxrouter-native-host.mjs"]
    }),
    "package/opencode.mjs":
      'import "./src/browser/runtime.mjs"\n',
    "package/opencode.d.mts": "export declare const x: number\n",
    "package/dist/plugin.js": "export const plugin = true\n",
    "package/dist/plugin.d.ts": "export declare const plugin: boolean\n",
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
      "#!/usr/bin/env node\n"
      + 'import "../src/browser/self-update.mjs"\n'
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
      + "export const here = import.meta.url\n"
      + "await Promise.resolve()\n"
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-a19-"))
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
async function expectRefusedUntouched(mutate, expectedProblems) {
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
    expect(error.detail.nextStep).toContain("Nothing was changed")
    for (const problem of expectedProblems)
      expect(error.detail.problems).toContainEqual(
        expect.objectContaining(problem))
    for (const [rel, body] of Object.entries(installedFrom(oldFiles)))
      expect(await readFile(join(installRoot, rel)))
        .toEqual(Buffer.from(body))
    const state = JSON.parse(await readFile(
      join(stateDir, "installed-files.json"), "utf8"))
    expect(state.version).toBe("0.7")
    expect((await readdir(stateDir)).sort())
      .toEqual(["installed-files.json"])
  } finally { await rm(root, { recursive: true, force: true }) }
}

describe("self-update module parse validation (A19)", () => {
  test("genuine modules (hashbang, import.meta, top-level await) apply",
    async () => {
      const oldFiles = packageFiles("0.7")
      const { root, installRoot, stateDir } =
        await makeInstall(oldFiles)
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir, files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
  test("truncated .mjs refuses; old install untouched", async () => {
    await expectRefusedUntouched(
      (files) => {
        files["package/src/browser/runtime.mjs"] =
          'import "./local-text.mjs"\n'
          + "export function start() { if (ready) {"
      },
      [{ kind: "unparseable-module",
          path: "src/browser/runtime.mjs" }])
  })
  test("corrupt native-host .mjs refuses; old install untouched",
    async () => {
      await expectRefusedUntouched(
        (files) => {
          files["package/bin/maxrouter-native-host.mjs"] =
            "#!/usr/bin/env node\nexport const = 3\n"
        },
        [{ kind: "unparseable-module",
            path: "bin/maxrouter-native-host.mjs" }])
    })
  test("truncated ESM .js under type:module refuses", async () => {
    await expectRefusedUntouched(
      (files) => {
        files["package/dist/plugin.js"] =
          "export const plugin = { start() {"
      },
      [{ kind: "unparseable-module", path: "dist/plugin.js" }])
  })
  test("every corrupt module is named, not just the first",
    async () => {
      await expectRefusedUntouched(
        (files) => {
          files["package/src/browser/runtime.mjs"] = "export const = 1\n"
          files["package/opencode.mjs"] = "import {\n"
        },
        [{ kind: "unparseable-module",
            path: "src/browser/runtime.mjs" },
         { kind: "unparseable-module", path: "opencode.mjs" }])
    })
})

describe("canonical Arena label variant suffix (A5)", () => {
  test("variant suffix stays distinct, vendor prefix drops", () => {
    expect(canonicalArenaModelLabel("GPT-5 Mini")).toBe("GPT-5 Mini")
    expect(canonicalArenaModelLabel("GPT-5")).toBe("GPT-5")
    expect(canonicalArenaModelLabel("OpenAI GPT-5 Mini"))
      .toBe("GPT-5 Mini")
    expect(canonicalArenaModelLabel("Anthropic claude-fixture-1"))
      .toBe("claude-fixture-1")
    expect(canonicalArenaModelLabel("Max Router")).toBe("Max Router")
    expect(arenaLabelMatches("GPT-5 Mini", "GPT-5")).toBe(false)
    expect(arenaLabelMatches("GPT-5 Mini", "GPT-5 Mini")).toBe(true)
  })
})
