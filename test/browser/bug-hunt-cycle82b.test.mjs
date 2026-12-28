// Bug hunt cycle 82, fixer lane B regression (H81-1).
//
// H81-1: self-update never compared the downloaded extension
// manifest against the installed one. Setup accepts only the
// exact reviewed permission set, but an update whose manifest
// added cookies/debugger/scripting, an <all_urls> host or
// content-script match, optional permissions, an
// externally_connectable surface, web-accessible matches, or a
// weakened content security policy applied silently over the
// working install, and the unpacked extension reloaded with
// the wider set already granted and no prompt. An update may
// now keep or narrow every permission-bearing field of the
// current install (a narrower respelling of a granted match
// pattern included); any expansion, an optional-to-required
// promotion, or a shape that cannot prove none refuses at
// package-validate before any state or install file is
// written, naming each added entry, old install intact.
// Fixture evidence only; no live claim.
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

const SITES = [
  "https://duck.ai/*", "https://g4f.dev/*",
  "https://askai.free/*", "https://t3.chat/*",
  "https://gemmaai.online/*", "https://app.infinall.ai/*",
  "https://arena.ai/*", "https://chat.deepseek.com/*"
]
const reviewedManifest = (version, extra = {}) => ({
  manifest_version: 3, name: "MaxRouter Existing Browser",
  version, key: EXISTING_BROWSER_EXTENSION_KEY,
  permissions: ["nativeMessaging", "tabs"],
  host_permissions: [...SITES],
  content_scripts: [{ js: ["content.js"], matches: [...SITES] }],
  ...extra
})
// Minimal complete package (cycle 65c fixture shape) carrying
// the reviewed permission set unless overridden.
function packageFiles(version, manifestExtra = {}) {
  const files = {
    "package/package.json": JSON.stringify(
      { name: "maxrouter", version: `${version}.0` }),
    "package/extension/manifest.json": JSON.stringify(
      reviewedManifest(version, manifestExtra)),
    "package/extension/background.js": `// background ${version}\n`,
    "package/extension/content.js": `// content ${version}\n`,
    "package/extension/popup.html": `<!-- popup ${version} -->\n`,
    "package/extension/popup.js": `// popup ${version}\n`,
    "package/extension/update.js": `// update ${version}\n`,
    "package/extension/update.css": `/* update ${version} */\n`,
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
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle82b-"))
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
async function expectRefused(newExtra, expectedAdded,
  oldExtra = {}) {
  const oldFiles = packageFiles("0.7", oldExtra)
  const { root, installRoot, stateDir } = await makeInstall(oldFiles)
  try {
    let error = null
    try {
      await applyExtractedUpdate({ installRoot, stateDir,
        files: packageFiles("0.8", newExtra),
        fromVersion: "0.7", toVersion: "0.8" })
    } catch (caught) { error = caught }
    expect(error?.message).toBe("SELF_UPDATE_PERMISSION_EXPANSION")
    expect(error.innerStage).toBe("package-validate")
    expect(error.detail.why).toContain("expand the extension")
    expect(error.detail.where)
      .toContain("before any install file is replaced")
    expect(error.detail.innerStage).toBe("package-validate")
    expect(error.detail.nextStep).toContain("Nothing was changed")
    expect(error.detail.nextStep)
      .toContain("Do not retry this release")
    expect(error.detail.fromVersion).toBe("0.7")
    expect(error.detail.toVersion).toBe("0.8")
    expect(error.detail.addedCount).toBe(expectedAdded.length)
    expect(error.detail.addedPermissions).toEqual(expectedAdded)
    // The old install is byte-for-byte untouched and no backup,
    // journal or state write was made.
    for (const [rel, body] of Object.entries(installedFrom(oldFiles)))
      expect(await readFile(join(installRoot, rel)))
        .toEqual(Buffer.from(body))
    expect((await readdir(stateDir)).sort())
      .toEqual(["installed-files.json"])
    return error
  } finally { await rm(root, { recursive: true, force: true }) }
}
async function expectApplied(newExtra, oldExtra = {}) {
  const oldFiles = packageFiles("0.7", oldExtra)
  const { root, installRoot, stateDir } = await makeInstall(oldFiles)
  try {
    const result = await applyExtractedUpdate({
      installRoot, stateDir, files: packageFiles("0.8", newExtra),
      fromVersion: "0.7", toVersion: "0.8" })
    expect(result.state).toBe("updated")
    const manifest = JSON.parse(await readFile(
      join(installRoot, "extension", "manifest.json"), "utf8"))
    expect(manifest.version).toBe("0.8")
    return manifest
  } finally { await rm(root, { recursive: true, force: true }) }
}
const added = (field, permission) => ({ field, permission })

describe("self-update permission expansion (H81-1)", () => {
  test("added API permissions refuse, named exactly", async () => {
    await expectRefused(
      { permissions: ["nativeMessaging", "tabs", "cookies",
          "debugger", "scripting"] },
      [added("permissions", "cookies"),
        added("permissions", "debugger"),
        added("permissions", "scripting")])
  }, 30_000)
  test("wider host permissions refuse", async () => {
    await expectRefused(
      { host_permissions: [...SITES, "<all_urls>",
          "https://example.com/*", "https://*.duck.ai/*",
          "*://duck.ai/*"] },
      [added("host_permissions", "<all_urls>"),
        added("host_permissions", "https://example.com/*"),
        added("host_permissions", "https://*.duck.ai/*"),
        added("host_permissions", "*://duck.ai/*")])
  }, 30_000)
  test("wider content-script matches refuse", async () => {
    await expectRefused(
      { content_scripts: [{ js: ["content.js"],
          matches: [...SITES, "https://example.com/*"] }] },
      [added("content_scripts.matches",
        "https://example.com/*")])
  }, 30_000)
  test("optional, external and web-accessible surfaces refuse",
    async () => {
      await expectRefused(
        { optional_permissions: ["cookies"],
          optional_host_permissions: ["https://example.com/*"],
          externally_connectable: {
            matches: ["https://example.com/*"],
            ids: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] },
          web_accessible_resources: [{
            resources: ["popup.html"],
            matches: ["https://example.com/*"] }] },
        [added("optional_permissions", "cookies"),
          added("optional_host_permissions",
            "https://example.com/*"),
          added("web_accessible_resources.matches",
            "https://example.com/*"),
          added("externally_connectable.matches",
            "https://example.com/*"),
          added("externally_connectable.ids",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")])
    }, 30_000)
  test("optional-to-required promotion refuses", async () => {
    await expectRefused(
      { permissions: ["nativeMessaging", "tabs", "storage"] },
      [added("permissions", "storage")],
      { optional_permissions: ["storage"] })
  }, 30_000)
  test("weakened or dropped CSP directives refuse", async () => {
    const oldExtra = { content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'" } }
    await expectRefused(
      { content_security_policy: { extension_pages:
          "script-src 'self' 'unsafe-eval'; object-src 'self'" } },
      [added("content_security_policy",
        "extension_pages script-src 'unsafe-eval'")],
      oldExtra)
    await expectRefused({}, [
      added("content_security_policy",
        "extension_pages script-src removed"),
      added("content_security_policy",
        "extension_pages object-src removed")], oldExtra)
  }, 30_000)
  test("unprovable permission shapes refuse", async () => {
    await expectRefused({ permissions: "cookies" },
      [added("permissions", "(invalid shape)")])
    await expectRefused(
      { permissions: ["nativeMessaging", "tabs", 123] },
      [added("permissions", "(invalid shape)")])
  }, 30_000)
  test("same permission set applies", async () => {
    const manifest = await expectApplied({})
    expect(manifest.permissions).toEqual(["nativeMessaging", "tabs"])
    expect(manifest.host_permissions).toEqual(SITES)
  }, 30_000)
  test("narrower permission set applies", async () => {
    const manifest = await expectApplied({
      permissions: ["nativeMessaging"],
      host_permissions: ["https://duck.ai/chat/*"],
      content_scripts: [{ js: ["content.js"],
        matches: ["https://duck.ai/chat/*"] }],
      // Already-required entries named optional expand nothing.
      optional_permissions: ["nativeMessaging"],
      optional_host_permissions: ["https://duck.ai/*"]
    })
    expect(manifest.permissions).toEqual(["nativeMessaging"])
  }, 30_000)
  test("monitor and popup name the exact refusal", async () => {
    expect(BUG_INNER_STAGES).toContain("package-validate")
    for (const extra of [{}, { innerStage: "package-validate" }]) {
      const event = sanitizeBugEvent({
        site: "arena", operation: "chat", stage: "chat-turn",
        outcome: "failed",
        error: Object.assign(new Error(
          "SELF_UPDATE_PERMISSION_EXPANSION"), extra),
        retry: { dispatched: false } })
      expect(event.detail.innerStage).toBe("package-validate")
      expect(event.detail.cause).toBe("update-failed")
      expect(event.detail.nextAction)
        .toBe("wait-for-complete-release")
    }
    const updateJs = await readFile(new URL(
      "../../extension/update.js", import.meta.url), "utf8")
    expect(updateJs).toContain("SELF_UPDATE_PERMISSION_EXPANSION")
    expect(updateJs).toContain("expand the extension")
  })
})
