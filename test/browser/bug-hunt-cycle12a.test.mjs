// Bug-hunt cycle 12, fixer lane A regressions (X4 + X1).
//
// X4: the extension names the exact rejected field
// field:"freshConversation" (background validateOp, content
// runOp), but the host response validator's field allowlist
// omitted it, so the precise BROWSER_REQUEST_INVALID reply was
// flattened into EXISTING_BROWSER_RESPONSE_INVALID. The content
// script's OpError field allowlist dropped it even earlier.
// Both allowlists now carry it, end to end.
//
// X1: self-update closure holes let a truncated package apply:
// import"./x" (no space) and template-literal dynamic imports
// were unmatched by the specifier regex, a "files" directory
// entry was satisfied by any one file under it, and the
// DeepSeek Harness entry integrations/deepseek-harness/index.ts
// could be absent entirely. Each hole now refuses before any
// install file is touched; the old install stays byte-identical.
import { describe, expect, test } from "bun:test"
import {
  mkdir, mkdtemp, readFile, readdir, rm, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import vm from "node:vm"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import {
  EXISTING_BROWSER_EXTENSION_KEY, validateExistingBrowserResponse
} from "../../src/browser/existing-browser.mjs"

describe("freshConversation field end to end (X4)", () => {
  test("host validator accepts the precise field reply", () => {
    const reply = validateExistingBrowserResponse({
      requestId: "request-1", ok: false,
      error: "BROWSER_REQUEST_INVALID", dispatched: false,
      errorStage: "request-shape", field: "freshConversation"
    }, "request-1", "chat-turn")
    expect(reply.error).toBe("BROWSER_REQUEST_INVALID")
    expect(reply.errorStage).toBe("request-shape")
    expect(reply.field).toBe("freshConversation")
    expect(reply.dispatched).toBe(false)
  })
  test("unknown field values and ok+field still refuse", () => {
    expect(() => validateExistingBrowserResponse({
      requestId: "request-1", ok: false,
      error: "BROWSER_REQUEST_INVALID", dispatched: false,
      errorStage: "request-shape", field: "cookie"
    }, "request-1", "chat-turn"))
      .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
    expect(() => validateExistingBrowserResponse({
      requestId: "request-1", ok: true, text: "hi",
      dispatched: true, field: "freshConversation"
    }, "request-1", "chat-turn"))
      .toThrow(/EXISTING_BROWSER_RESPONSE_INVALID/)
  })
  test("content script names freshConversation, not a bare code",
    async () => {
      const source = await readFile(new URL(
        "../../extension/content.js", import.meta.url), "utf8")
      let listener = null
      const sandbox = {
        console, setTimeout, clearTimeout, setInterval,
        clearInterval,
        location: { origin: "https://duck.ai" },
        document: { body: null, documentElement: null,
          readyState: "complete", title: "",
          querySelectorAll: () => [], addEventListener: () => {} },
        chrome: { runtime: { id: "test-extension",
          getManifest: () => ({ version: "0.8" }),
          onMessage: { addListener: (fn) => { listener = fn } } } }
      }
      sandbox.globalThis = sandbox
      vm.createContext(sandbox)
      vm.runInContext(source, sandbox)
      expect(typeof listener).toBe("function")
      const reply = await new Promise((resolve) => {
        listener({ type: "maxrouter-op", op: "chat-turn",
          siteId: "duckai", model: { label: "M", value: "m" },
          prompt: "hi", timeoutMs: 15000,
          freshConversation: "yes" },
          { id: "test-extension" }, resolve)
      })
      expect(reply).toEqual({
        ok: false, error: "BROWSER_REQUEST_INVALID",
        dispatched: false, errorStage: "request-shape",
        field: "freshConversation" })
      // And the host validator accepts exactly that reply shape.
      const validated = validateExistingBrowserResponse(
        { requestId: "request-1", ...reply },
        "request-1", "chat-turn")
      expect(validated.field).toBe("freshConversation")
    })
})

// Small complete package (cycle-2 fixture shape) plus the
// examples/ and integrations/deepseek-harness/ shipped
// directories, a no-space side-effect import of a present
// module, and an interpolated template dynamic import whose
// static prefix/suffix matches a shipped plugin file.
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
    "package/src/browser/plugins/alpha.mjs": "// plugin\n",
    "package/src/browser/runtime.mjs":
      'import"./local-text.mjs"\n'
      + 'import "./bug-monitor.mjs"\n'
      + "const name = \"alpha\"\n"
      + "await import(`./plugins/${name}.mjs`)\n"
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-x1-"))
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

describe("self-update closure holes (X1)", () => {
  test("complete package with no-space + template imports applies",
    async () => {
      const oldFiles = packageFiles("0.7")
      const { root, installRoot, stateDir } =
        await makeInstall(oldFiles)
      try {
        const result = await applyExtractedUpdate({
          installRoot, stateDir, files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
        expect(await readFile(join(installRoot,
          "integrations/deepseek-harness/index.ts"), "utf8"))
          .toContain("adapter")
      } finally { await rm(root, { recursive: true, force: true }) }
    })
  test("no-space import of a missing module refuses", async () => {
    await expectRefused(
      (files) => {
        files["package/src/browser/runtime.mjs"] =
          'import"./missing-nospace.mjs"\n'
      },
      [{ kind: "missing-import",
          path: "src/browser/missing-nospace.mjs",
          referencedBy: "src/browser/runtime.mjs" }])
  })
  test("template-literal dynamic import of missing module refuses",
    async () => {
      await expectRefused(
        (files) => {
          files["package/src/browser/runtime.mjs"] =
            "await import(`./missing-template.mjs`)\n"
        },
        [{ kind: "missing-import",
            path: "src/browser/missing-template.mjs",
            referencedBy: "src/browser/runtime.mjs" }])
    })
  test("interpolated template import with absent static dir refuses",
    async () => {
      await expectRefused(
        (files) => {
          delete files["package/src/browser/plugins/alpha.mjs"]
        },
        [{ kind: "missing-import",
            path: "src/browser/plugins/*.mjs",
            referencedBy: "src/browser/runtime.mjs" }])
    })
  test("DSH index.ts absence refuses despite sibling files",
    async () => {
      await expectRefused(
        (files) => {
          delete files[
            "package/integrations/deepseek-harness/index.ts"]
        },
        [{ kind: "missing-shipped-path",
            path: "integrations/deepseek-harness/index.ts",
            referencedBy: "package.json files" }])
    })
  test("files-dir satisfied by junk file only refuses", async () => {
    await expectRefused(
      (files) => {
        delete files["package/integrations/deepseek-harness/index.ts"]
        delete files["package/integrations/deepseek-harness/bridge.ts"]
        delete files["package/integrations/deepseek-harness/README.md"]
        files["package/integrations/deepseek-harness/junk.txt"] =
          "junk\n"
        delete files["package/examples/smoke.mjs"]
        files["package/examples/junk.txt"] = "junk\n"
      },
      [{ kind: "missing-shipped-path",
          path: "integrations/deepseek-harness/index.ts",
          referencedBy: "package.json files" },
       { kind: "missing-shipped-path",
          path: "integrations/deepseek-harness/bridge.ts",
          referencedBy: "package.json files" },
       { kind: "missing-shipped-path",
          path: "examples/smoke.mjs",
          referencedBy: "package.json files" }])
  })
})
