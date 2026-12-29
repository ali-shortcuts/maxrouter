// Bug-hunt cycle 74, fixer lane B regression (H73-3).
//
// Self-update package closure covered module imports,
// require/import-meta resolve calls, manifest, HTML src/href
// and CSS references, but never the other ways shipped code
// loads a sibling file at runtime: a worker script loading
// helpers through the importScripts global, an import map in
// a shipped page, or a Worker/SharedWorker constructor. A
// truncated release whose background/popup code named a
// missing helper, mapped module or worker script applied
// "successfully" and the removal step then deleted the old
// copy, bricking the extension on its next start. Those
// references are now part of the closure proven before any
// install file is touched: static string forms must resolve
// to a shipped file exactly, an interpolated template is
// proven from its static prefix/suffix bound, a concatenation
// with a non-literal part refuses fail-closed (the H63-7
// rule), and the old install stays byte-for-byte intact.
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

// Minimal complete package (self-update.test.mjs fixture
// shape), plus target files only the form under test names,
// so no other closure rule can mask the verdict.
function packageFiles(version, mutate = null) {
  const files = {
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
    "package/extension/helper.js": `// helper ${version}\n`,
    "package/extension/worker.js": `// worker ${version}\n`,
    "package/extension/lib.js": `// lib ${version}\n`,
    "package/extension/helpers/a.js": `// helpers a ${version}\n`,
    "package/bin/maxrouter-native-host.mjs": `// host ${version}\n`,
    "package/bin/maxrouter.mjs": `// cli ${version}\n`,
    "package/bin/maxrouter-mcp.mjs": `// mcp ${version}\n`,
    "package/src/browser/self-update.mjs":
      `// self-update ${version}\n`,
    "package/src/browser/existing-browser.mjs":
      `// bridge ${version}\n`,
    "package/src/browser/extension-popup.mjs":
      `// popup-host ${version}\n`,
    "package/src/browser/profiles.mjs": `// profiles ${version}\n`,
    "package/src/browser/bug-monitor.mjs": `// monitor ${version}\n`
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle74b-"))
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
    return result
  } finally { await rm(root, { recursive: true, force: true }) }
}
const inBackground = (source) => (files) => {
  files["package/extension/background.js"] = source
}
const inPopup = (source) => (files) => {
  files["package/extension/popup.js"] = source
}
const inPopupHtml = (source) => (files) => {
  files["package/extension/popup.html"] = source
}
const drop = (...rels) => (files) => {
  for (const rel of rels) delete files[`package/${rel}`]
}
const both = (...mutates) => (files) => {
  for (const mutate of mutates) mutate(files)
}

describe("self-update importScripts closure (H73-3)", () => {
  test("missing static targets refuse, old install kept",
    async () => {
      const missing = {
        kind: "missing-import-scripts-target",
        path: "extension/helper.js",
        referencedBy: "extension/background.js" }
      const forms = [
        'importScripts("./helper.js")\n',
        // A bare name is relative to the worker script too.
        'importScripts("helper.js")\n',
        'self.importScripts("./helper.js")\n',
        'globalThis.importScripts( /* c */ "./helper.js" )\n',
        // Every argument is a loaded script, not just the first.
        'importScripts("./lib.js", "./helper.js")\n',
        'importScripts(`./helper.js`)\n',
        'importScripts("./hel" + "per.js")\n',
        // Root-relative names resolve at the extension root.
        'importScripts("/helper.js")\n'
      ]
      for (const form of forms)
        await expectRefused(both(inBackground(form),
          drop("extension/helper.js")), [missing])
    }, 120_000)
  test("interpolated and non-literal forms fail closed",
    async () => {
      await expectRefused(both(
        inBackground(
          'const n = "a"\nimportScripts(`./helpers/${n}.js`)\n'),
        drop("extension/helpers/a.js")),
        [{ kind: "missing-import-scripts-target",
          path: "extension/helpers/*.js",
          referencedBy: "extension/background.js" }])
      await expectRefused(both(
        inBackground(
          'export const load = (ext) =>'
          + ' importScripts("./helper" + ext)\n'),
        drop("extension/helper.js")),
        [{ kind: "unprovable-import-scripts-specifier",
          path: "./helper*",
          referencedBy: "extension/background.js" }])
      await expectRefused(
        inBackground(
          'export const load = (name) =>'
          + ' importScripts(`${name}.js`)\n'),
        [{ kind: "unprovable-import-scripts-specifier",
          path: "*.js",
          referencedBy: "extension/background.js" }])
    }, 60_000)
  test("present, external and dynamic forms apply", async () => {
    const forms = [
      'importScripts("./helper.js", "./lib.js")\n',
      'importScripts("/helper.js")\n',
      'const n = "a"\nimportScripts(`./helpers/${n}.js`)\n',
      // External scripts are not archive files an update
      // could delete; a plain dynamic name names nothing
      // static to judge (the dynamic-import rule).
      'importScripts("https://example.invalid/x.js")\n',
      'export const load = (name) => importScripts(name)\n',
      // A member call on another object is not the worker
      // global.
      'export const load = (host) =>'
        + ' host.importScripts("./missing.js")\n'
    ]
    for (const form of forms)
      await expectApplied(inBackground(form))
  }, 120_000)
})

describe("self-update Worker closure (H73-3)", () => {
  test("missing static targets refuse, old install kept",
    async () => {
      const missing = {
        kind: "missing-worker-target",
        path: "extension/worker.js",
        referencedBy: "extension/popup.js" }
      const forms = [
        'export const w = new Worker("./worker.js")\n',
        'export const w = new SharedWorker("./worker.js")\n',
        'export const w = new window.Worker("./worker.js",'
          + ' { type: "module" })\n',
        'export const w = new Worker("worker.js")\n',
        'export const w = new Worker("/worker.js")\n',
        'export const w = new Worker(`./worker.js`)\n',
        'export const w = new Worker("./wor" + "ker.js")\n',
        'export const w = new Worker('
          + 'new URL("./worker.js", import.meta.url))\n'
      ]
      for (const form of forms)
        await expectRefused(both(inPopup(form),
          drop("extension/worker.js")), [missing])
    }, 120_000)
  test("interpolated and non-literal forms fail closed",
    async () => {
      await expectRefused(both(
        inPopup('export const make = (n) =>'
          + ' new Worker(`./helpers/${n}.js`)\n'),
        drop("extension/helpers/a.js")),
        [{ kind: "missing-worker-target",
          path: "extension/helpers/*.js",
          referencedBy: "extension/popup.js" }])
      await expectRefused(both(
        inPopup('export const make = (ext) =>'
          + ' new Worker("./worker" + ext)\n'),
        drop("extension/worker.js")),
        [{ kind: "unprovable-worker-specifier",
          path: "./worker*",
          referencedBy: "extension/popup.js" }])
      await expectRefused(
        inPopup('export const make = (name) =>'
          + ' new SharedWorker(`${name}.js`)\n'),
        [{ kind: "unprovable-worker-specifier",
          path: "*.js",
          referencedBy: "extension/popup.js" }])
    }, 60_000)
  test("present, external and dynamic forms apply", async () => {
    const forms = [
      'export const w = new Worker("./worker.js",'
        + ' { type: "module" })\n',
      'export const w = new Worker('
        + 'new URL("./worker.js", import.meta.url))\n',
      'export const make = (n) =>'
        + ' new Worker(`./helpers/${n}.js`)\n',
      'export const w = new Worker('
        + '"https://example.invalid/w.js")\n',
      'export const w = new Worker('
        + 'URL.createObjectURL(new Blob(["x"])))\n',
      'export const make = (name) => new Worker(name)\n',
      // A member constructor on another object is not the
      // platform Worker.
      'export const make = (host) =>'
        + ' new host.Worker("./missing.js")\n'
    ]
    for (const form of forms)
      await expectApplied(inPopup(form))
  }, 120_000)
})

describe("self-update importmap closure (H73-3)", () => {
  const page = (map) => "<!doctype html>\n"
    + '<script type="importmap">\n' + map + "\n</script>\n"
  test("missing mapped targets refuse, old install kept",
    async () => {
      const missing = {
        kind: "missing-importmap-target",
        path: "extension/lib.js",
        referencedBy: "extension/popup.html" }
      const maps = [
        '{"imports":{"#lib":"./lib.js"}}',
        '{"imports":{"/lib.js":"./lib.js"}}',
        '{"scopes":{"/popup.html":{"#lib":"./lib.js"}}}',
        '{"imports":{"#lib":"/lib.js"}}'
      ]
      for (const map of maps)
        await expectRefused(both(inPopupHtml(page(map)),
          drop("extension/lib.js")), [missing])
      // Script end tags may carry whitespace/attributes
      // (</script\t\n bar>); the import map must still be
      // scanned, never skipped as unparseable HTML.
      await expectRefused(both(inPopupHtml(
        "<!doctype html>\n<script type=\"importmap\">\n"
        + '{"imports":{"#lib":"./lib.js"}}'
        + "\n</script\t\n bar>\n"),
        drop("extension/lib.js")), [missing])
      // A trailing-slash prefix mapping needs a shipped file
      // under the mapped directory.
      await expectRefused(both(
        inPopupHtml(page(
          '{"imports":{"#helpers/":"./helpers/"}}')),
        drop("extension/helpers/a.js")),
        [{ kind: "missing-importmap-target",
          path: "extension/helpers/*",
          referencedBy: "extension/popup.html" }])
    }, 120_000)
  test("unparseable and non-URL map values refuse", async () => {
    await expectRefused(inPopupHtml(page('{"imports":')),
      [{ kind: "unparseable-importmap",
        path: "extension/popup.html" }])
    await expectRefused(inPopupHtml(page(
      '{"imports":{"#lib":"lib.js"}}')),
      [{ kind: "unprovable-importmap-target",
        path: "lib.js",
        referencedBy: "extension/popup.html" }])
    await expectRefused(inPopupHtml(page(
      '{"imports":{"#lib":42}}')),
      [{ kind: "unprovable-importmap-target",
        path: "#lib",
        referencedBy: "extension/popup.html" }])
  }, 60_000)
  test("present and external mapped targets apply", async () => {
    const maps = [
      '{"imports":{"#lib":"./lib.js"}}',
      '{"imports":{"#helpers/":"./helpers/"},'
        + '"scopes":{"/popup.html":{"#lib":"./lib.js"}}}',
      '{"imports":{"#cdn":"https://example.invalid/lib.js",'
        + '"#inline":"data:text/javascript,export default 1"}}'
    ]
    for (const map of maps)
      await expectApplied(inPopupHtml(page(map)))
    // Attribute spelling variants still name an import map.
    await expectApplied(inPopupHtml(
      "<script type='importmap'>"
      + '{"imports":{"#lib":"./lib.js"}}</script>\n'))
    await expectApplied(inPopupHtml(
      "<script type=importmap>"
      + '{"imports":{"#lib":"./lib.js"}}</script>\n'))
  }, 120_000)
  test("real shipped self-update source passes its own scan",
    async () => {
      const real = await readFile(new URL(
        "../../src/browser/self-update.mjs", import.meta.url),
        "utf8")
      await expectApplied((files) => {
        files["package/src/browser/self-update.mjs"] = real
        files["package/src/browser/local-text.mjs"] =
          "// local text\n"
      })
    }, 30_000)
})
