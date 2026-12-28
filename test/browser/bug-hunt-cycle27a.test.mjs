// Bug-hunt cycle 27, fixer lane A regressions (H26-1 + H26-4).
//
// H26-1: uninstall ownership proof counted generic subfolder
// names: a foreign folder holding only browser/ and config/
// subfolders (contents uninspected) was judged a MaxRouter-owned
// root and recursively deleted. Generic names alone now prove
// nothing; legacy evidence needs a MaxRouter-specific artifact
// inside a subfolder and no foreign entry at the top level or
// one level inside any known subfolder, and the marker stamp
// applies the same contents rule. The PowerShell twins mirror
// it (structure assertions; execution NOT_RUN on Linux).
//
// H26-4: a comment between the import/export/from/require
// keyword and its specifier defeated self-update closure
// validation, so a truncated release missing that module
// applied. Comments are trivia in specifier extraction now,
// including dynamic import(/*c*/"./x"), template-literal and
// static string-concatenation forms; a package missing any of
// those modules refuses before any install file is touched.
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runUninstall } from "../../src/browser/uninstall.mjs"
import {
  ensureOwnedRootMarker, ownedRootEvidence
} from "../../src/browser/owned-root.mjs"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle27a-"))
  try { return await fn(root) }
  finally { await rm(root, { recursive: true, force: true }) }
}
const put = async (path, body = "x") => {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, body)
}

describe("uninstall ownership contents proof (H26-1)", () => {
  test("foreign browser/ + config/ folder is refused, nothing deleted",
    async () => {
      await withTemp(async (root) => {
        const home = join(root, "home")
        const foreign = join(root, "foreign")
        await mkdir(home, { recursive: true })
        await put(join(foreign, "browser", "family-photo.jpg"))
        await put(join(foreign, "config", "tax-return.pdf"))
        const evidence = await ownedRootEvidence(foreign)
        expect(evidence.owned).toBe(false)
        expect(evidence.innerStage).toBe("ownership-proof-contents")
        expect(evidence.unknown).toContain("browser/family-photo.jpg")
        expect(evidence.unknown).toContain("config/tax-return.pdf")
        let failure
        try {
          await runUninstall({ confirm: true, home,
            env: { MAXROUTER_BROWSER_DIR: foreign },
            platform: process.platform })
        } catch (error) { failure = error }
        expect(failure?.message).toContain("UNINSTALL_UNSAFE")
        expect(failure?.message).toContain("ownership proof")
        expect(failure?.message)
          .toContain("innerStage=ownership-proof-contents")
        expect(failure?.message)
          .toContain("browser/family-photo.jpg")
        expect(failure?.message).toContain("next step")
        expect(failure?.message).toContain("Nothing was deleted")
        expect(existsSync(join(foreign, "browser",
          "family-photo.jpg"))).toBe(true)
        expect(existsSync(join(foreign, "config",
          "tax-return.pdf"))).toBe(true)
      })
    })
  test("empty generic subfolders alone prove nothing", async () => {
    await withTemp(async (root) => {
      const bare = join(root, "bare")
      await mkdir(join(bare, "browser"), { recursive: true })
      await mkdir(join(bare, "config"), { recursive: true })
      await mkdir(join(bare, "bug-monitor"), { recursive: true })
      const evidence = await ownedRootEvidence(bare)
      expect(evidence.owned).toBe(false)
      expect(evidence.why).toContain("generic names alone")
      expect(existsSync(bare)).toBe(true)
    })
  })
  test("foreign contents defeat a real artifact beside them",
    async () => {
      await withTemp(async (root) => {
        const mixed = join(root, "mixed")
        await put(join(mixed, "config", "existing-browser.token"))
        await put(join(mixed, "browser", "notes.txt"))
        const evidence = await ownedRootEvidence(mixed)
        expect(evidence.owned).toBe(false)
        expect(evidence.unknown).toContain("browser/notes.txt")
      })
    })
  test("legit legacy one-root layout still uninstalls", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home")
      const legacy = join(root, "legacy-root")
      await mkdir(home, { recursive: true })
      await put(join(legacy, "browser", "duckai",
        "11111111-1111-4111-8111-111111111111", "Preferences"), "{}")
      await put(join(legacy, "config", "browser.json"), "{}")
      await put(join(legacy, "config", "connections.json"), "{}")
      await put(join(legacy, "config", "updates",
        "installed-files.json"), "{}")
      await put(join(legacy, "bug-monitor", "maxrouter-bugs.jsonl"))
      const evidence = await ownedRootEvidence(legacy)
      expect(evidence).toEqual(
        { owned: true, via: "legacy-evidence", unknown: [] })
      const done = await runUninstall({ confirm: true, home,
        env: { MAXROUTER_BROWSER_DIR: legacy },
        platform: process.platform })
      expect(done.removed).toContain(legacy)
      expect(existsSync(legacy)).toBe(false)
    })
  })
  test("config pair inside config/ is artifact evidence", async () => {
    await withTemp(async (root) => {
      const legacy = join(root, "legacy")
      await mkdir(join(legacy, "browser"), { recursive: true })
      await put(join(legacy, "config", "browser.json"), "{}")
      await put(join(legacy, "config", "accounts.json"), "{}")
      expect((await ownedRootEvidence(legacy)).owned).toBe(true)
    })
  })
  test("marker is never stamped over foreign subfolder contents",
    async () => {
      await withTemp(async (root) => {
        const foreign = join(root, "foreign")
        await put(join(foreign, "browser", "keep.txt"))
        await mkdir(join(foreign, "config"), { recursive: true })
        expect(await ensureOwnedRootMarker(foreign, "root"))
          .toBe(false)
        expect(existsSync(join(foreign, ".maxrouter-owned.json")))
          .toBe(false)
        const shaped = join(root, "shaped")
        await put(join(shaped, "config", "browser.json"), "{}")
        await mkdir(join(shaped, "browser"), { recursive: true })
        expect(await ensureOwnedRootMarker(shaped, "root")).toBe(true)
        expect((await ownedRootEvidence(shaped)).via).toBe("marker")
      })
    })
  test("PowerShell twins mirror the contents rule (NOT_RUN here)",
    async () => {
      const ps1 = await readFile(
        join(repoRoot, "scripts", "uninstall-windows.ps1"), "utf8")
      expect(ps1).toContain("Test-SubdirArtifact")
      expect(ps1).toContain("Test-TreeKnown")
      expect(ps1).not.toContain("$layout.Count -ge 2")
      const setup = await readFile(
        join(repoRoot, "scripts", "setup-windows.ps1"), "utf8")
      expect(setup).toContain("Contents, not names (H26-1)")
    })
})

// Small complete package (cycle-12 fixture shape).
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
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle27a-"))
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
const missing = (name) => ({ kind: "missing-import",
  path: `src/browser/${name}`,
  referencedBy: "src/browser/runtime.mjs" })

describe("self-update comment-trivia closure (H26-4)", () => {
  test("every comment form naming a missing module refuses",
    async () => {
      await expectRefused(
        (files) => {
          files["package/src/browser/runtime.mjs"] = [
            'import /*c*/ "./missing-a.mjs"',
            "import // line comment",
            '  "./missing-b.mjs"',
            'import value /*c*/ from /*c*/ "./missing-c.mjs"',
            'export { value } from /*c*/ "./missing-d.mjs"',
            'export * as ns from // line comment',
            '  "./missing-e.mjs"',
            'await import(/*c*/"./missing-f.mjs")',
            'await import /*c*/ ( /*c*/ "./missing-g.mjs" )',
            'const req = require(/*c*/"./missing-h.mjs")',
            "await import(/*c*/`./missing-i.mjs`)",
            'await import("./missing-" + "j.mjs")',
            "export const kept = [value, ns, req]"
          ].join("\n") + "\n"
        },
        ["missing-a.mjs", "missing-b.mjs", "missing-c.mjs",
          "missing-d.mjs", "missing-e.mjs", "missing-f.mjs",
          "missing-g.mjs", "missing-h.mjs", "missing-i.mjs",
          "missing-j.mjs"].map(missing))
    })
  test("comment forms naming present modules still apply",
    async () => {
      const oldFiles = packageFiles("0.7")
      const { root, installRoot, stateDir } =
        await makeInstall(oldFiles)
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir,
          files: packageFiles("0.8", (files) => {
            files["package/src/browser/runtime.mjs"] = [
              'import /*c*/ "./local-text.mjs"',
              "import // line comment",
              '  "./bug-monitor.mjs"',
              'await import(/*c*/"./local-text.mjs")',
              "await import(/*c*/`./bug-monitor.mjs`)",
              'await import("./local-" + "text.mjs")'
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
