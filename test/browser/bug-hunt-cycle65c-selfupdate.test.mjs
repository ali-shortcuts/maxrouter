// Bug-hunt cycle 65, fixer lane C regression (H63-7, H63-8).
//
// H63-7: self-update package closure missed a dynamic
// import/require whose argument concatenates literal parts
// with a non-literal part. The quoted pattern suppresses a
// first literal followed by a plus, the template pattern
// suppresses a template followed by a plus, and the concat
// pattern requires every part quoted, so a truncated release
// whose code built a relative specifier that way applied
// "successfully" and the removal step deleted the old copy
// of the named module. Such a concatenation is now refused
// fail-closed before any install file is touched, naming the
// exact static bound; an all-literal concatenation mixing a
// static template part is judged exactly. The old install
// stays byte-for-byte intact, including the omitted target.
//
// H63-8: backup pruning deleted every real directory in the
// state folder whose name merely started with the backup
// prefix, recursively. An older directory is now pruned only
// when it is provably a backup MaxRouter created: the exact
// minted name shape, plain file/directory contents, and the
// ownership marker stamped inside it at creation (bound to
// that exact name), or the exact name the previous update
// recorded in last-update.json for a pre-marker backup.
// Foreign backup-prefixed folders, exact-shape unrecorded
// folders, mismatched markers, symlinked contents and
// symlinks wearing a backup name all survive untouched.
import { describe, expect, test } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import {
  lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { applyExtractedUpdate }
  from "../../src/browser/self-update.mjs"
import { EXISTING_BROWSER_EXTENSION_KEY }
  from "../../src/browser/existing-browser.mjs"

// Minimal complete package (self-update.test.mjs fixture
// shape), plus a target module only the form under test
// names, so no other closure rule can mask the verdict.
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
    "package/src/browser/bug-monitor.mjs": `// monitor ${version}\n`,
    "package/src/browser/target.mjs": `// target ${version}\n`
  }
  if (mutate) mutate(files)
  return Object.entries(files).map(([path, body]) =>
    ({ path, data: Buffer.from(body) }))
}
const installedFrom = (files) => Object.fromEntries(files.map(
  ({ path, data }) => [path.replace(/^package\//, ""), data]))

async function makeInstall(oldFiles) {
  const root = await mkdtemp(join(tmpdir(), "maxrouter-cycle65c-"))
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
const withSelfUpdate = (source) => (files) => {
  files["package/src/browser/self-update.mjs"] = source
}
const dropTarget = (files) => {
  delete files["package/src/browser/target.mjs"]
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
const unprovable = (path) => ({
  kind: "unprovable-import-specifier", path,
  referencedBy: "src/browser/self-update.mjs" })

describe("self-update non-literal concat closure (H63-7)", () => {
  test("non-literal concat forms refuse, old install kept",
    async () => {
      const cases = [
        ['export const load = (ext) => import("./target" + ext)\n',
          "./target*"],
        ['export const load = (name) => import("./" + name + ".mjs")\n',
          "./*.mjs"],
        ['export const load = (prefix) => import(prefix + "/target.mjs")\n',
          "*/target.mjs"],
        ['export const load = (ext) => require("./target" + ext)\n',
          "./target*"],
        ['export const load = (ext) => import(("./target" + ext))\n',
          "./target*"],
        ['export const load = (ext) => import("./target" + (ext))\n',
          "./target*"],
        ['export const load = (ext) => import(`./target` + ext)\n',
          "./target*"],
        ['export const load = (ext) => import("./tar" + "get" + ext)\n',
          "./target*"],
        ['export const load = (name) => import("#dir/" + name)\n',
          "#dir/*"],
        ['export const load = (name) => import(name + ".mjs")\n',
          "*.mjs"],
        ['export const load = (ext) => require?.("./target" + ext)\n',
          "./target*"],
        ['export const load = (ext) => import /* c */ ("./target" + ext)\n',
          "./target*"],
        ['export const load = (flag) => import("./target"'
          + ' + (flag ? ".mjs" : ".js"))\n',
          "./target*"],
        // Even a builtin-shaped bound refuses: the exact
        // specifier is unprovable, exactly as a dynamic
        // resolve argument already refuses.
        ['export const load = (name) => import("node:" + name)\n',
          "node:*"]
      ]
      for (const [form, bound] of cases)
        await expectRefused((files) => {
          dropTarget(files); withSelfUpdate(form)(files)
        }, [unprovable(bound)])
    }, 120_000)
  test("all-literal template concat, missing target refuses",
    async () => {
      const forms = [
        'export const load = () => import(`./target` + ".mjs")\n',
        'export const load = () => import("./target" + `.mjs`)\n'
      ]
      for (const form of forms)
        await expectRefused((files) => {
          dropTarget(files); withSelfUpdate(form)(files)
        }, [{ kind: "missing-import",
          path: "src/browser/target.mjs",
          referencedBy: "src/browser/self-update.mjs" }])
    }, 60_000)
  test("provable concat forms with present target apply",
    async () => {
      const forms = [
        'export const load = () => import("./tar" + "get.mjs")\n',
        'export const load = () => import(`./target` + ".mjs")\n',
        'export const load = () => import("./target" + `.mjs`)\n',
        'export const load = () => import("./target.mjs")\n',
        'export const load = () => import("node:" + "fs")\n',
        // A member call on another object is not a dynamic
        // import or the ambient require.
        'export const load = (loader, ext) =>'
          + ' loader.import("./target" + ext)\n'
      ]
      for (const form of forms)
        await expectApplied(withSelfUpdate(form))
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

const STAMP = "2026-01-01T00-00-00-000Z"
const backupName = (version, suffix) =>
  `backup-${version}-${STAMP}-${suffix}`
async function plantDir(stateDir, name, files) {
  for (const [rel, body] of Object.entries(files)) {
    const path = join(stateDir, name, rel)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
}
const markerFor = (name, fromVersion) => JSON.stringify({
  owner: "maxrouter", version: 1, kind: "self-update-backup",
  backupDir: name, fromVersion, toVersion: "0.7",
  at: "2026-01-01T00:00:00.000Z" })
const exists = (path) => lstat(path).then(() => true, () => false)

describe("self-update backup prune ownership (H63-8)", () => {
  test("foreign dirs survive; only proven backup pruned",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(packageFiles("0.7"))
      try {
        const foreign = [
          "backup-family-photos", "backup-2020-taxes",
          // Exact minted shape, but no marker and never
          // recorded: not provably ours.
          backupName("0.7", "abcdef012345"),
          // Marker bound to a different directory name.
          backupName("0.6", "111111111111")
        ]
        for (const name of foreign)
          await plantDir(stateDir, name,
            { "nested/precious.txt": `precious ${name}\n` })
        await writeFile(join(stateDir,
          foreign.at(-1), ".maxrouter-backup.json"),
          markerFor(backupName("0.6", "222222222222"), "0.6"))
        // A regular file wearing a backup name is not a
        // directory and is never pruned either.
        await writeFile(join(stateDir, "backup-notes.txt"),
          "user notes\n")
        // The one provable older backup: exact shape, plain
        // contents, marker bound to its own name.
        const proven = backupName("0.6", "333333333333")
        await plantDir(stateDir, proven, {
          ".maxrouter-backup.json": markerFor(proven, "0.6"),
          "extension/background.js": "// background 0.6\n"
        })
        const result = await applyExtractedUpdate({
          installRoot, stateDir, files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
        for (const name of foreign)
          expect(await readFile(join(stateDir, name,
            "nested/precious.txt"), "utf8"))
            .toBe(`precious ${name}\n`)
        expect(await readFile(join(stateDir, "backup-notes.txt"),
          "utf8")).toBe("user notes\n")
        expect(await exists(join(stateDir, proven))).toBe(false)
        // The current backup is kept and carries its bound
        // ownership marker beside the backed-up files.
        const last = JSON.parse(await readFile(
          join(stateDir, "last-update.json"), "utf8"))
        expect(last.backupDir).toMatch(
          /^backup-0\.7-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{12}$/)
        const marker = JSON.parse(await readFile(join(stateDir,
          last.backupDir, ".maxrouter-backup.json"), "utf8"))
        expect(marker).toMatchObject({ owner: "maxrouter",
          version: 1, kind: "self-update-backup",
          backupDir: last.backupDir, fromVersion: "0.7",
          toVersion: "0.8" })
        expect(await readFile(join(stateDir, last.backupDir,
          "extension/background.js"), "utf8"))
          .toContain("0.7")
      } finally { await rm(root, { recursive: true, force: true }) }
    }, 30_000)
  test("recorded pre-marker backup pruned, unrecorded kept",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(packageFiles("0.7"))
      try {
        const legacy = backupName("0.6", "444444444444")
        const unrecorded = backupName("0.6", "555555555555")
        for (const name of [legacy, unrecorded])
          await plantDir(stateDir, name,
            { "extension/background.js": "// background 0.6\n" })
        await writeFile(join(stateDir, "last-update.json"),
          JSON.stringify({ fromVersion: "0.6", toVersion: "0.7",
            backupDir: legacy, at: "2026-01-01T00:00:00.000Z",
            replaced: 1, added: 0, removed: 0 }))
        const result = await applyExtractedUpdate({
          installRoot, stateDir, files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8" })
        expect(result.state).toBe("updated")
        expect(await exists(join(stateDir, legacy))).toBe(false)
        expect(await readFile(join(stateDir, unrecorded,
          "extension/background.js"), "utf8"))
          .toContain("0.6")
      } finally { await rm(root, { recursive: true, force: true }) }
    }, 30_000)
  test("next update prunes the marked backup, foreign kept",
    async () => {
      const { root, installRoot, stateDir } =
        await makeInstall(packageFiles("0.7"))
      try {
        await plantDir(stateDir, "backup-family-photos",
          { "precious.txt": "precious\n" })
        await applyExtractedUpdate({ installRoot, stateDir,
          files: packageFiles("0.8"),
          fromVersion: "0.7", toVersion: "0.8" })
        const first = JSON.parse(await readFile(
          join(stateDir, "last-update.json"), "utf8")).backupDir
        expect(await exists(join(stateDir, first))).toBe(true)
        await applyExtractedUpdate({ installRoot, stateDir,
          files: packageFiles("0.9"),
          fromVersion: "0.8", toVersion: "0.9" })
        const second = JSON.parse(await readFile(
          join(stateDir, "last-update.json"), "utf8")).backupDir
        expect(second).not.toBe(first)
        expect(await exists(join(stateDir, first))).toBe(false)
        expect(await exists(join(stateDir, second))).toBe(true)
        expect(await readFile(join(stateDir,
          "backup-family-photos/precious.txt"), "utf8"))
          .toBe("precious\n")
      } finally { await rm(root, { recursive: true, force: true }) }
    }, 30_000)
  test.skipIf(!canCreateSymlink)(
    "symlink contents or name defeat pruning", async () => {
    const { root, installRoot, stateDir } =
      await makeInstall(packageFiles("0.7"))
    try {
      const outside = join(root, "outside")
      await mkdir(outside, { recursive: true })
      await writeFile(join(outside, "precious.txt"), "precious\n")
      // Provable shape and marker, but a symlinked entry
      // inside: contents are not the plain files a backup
      // holds, so the directory is left alone.
      const withLink = backupName("0.6", "666666666666")
      await plantDir(stateDir, withLink, {
        ".maxrouter-backup.json": markerFor(withLink, "0.6"),
        "extension/background.js": "// background 0.6\n"
      })
      await symlink(outside, join(stateDir, withLink, "linked"),
        "junction")
      // A symlink wearing an exact backup name is never
      // followed or deleted.
      const linkName = backupName("0.6", "777777777777")
      await symlink(outside, join(stateDir, linkName), "junction")
      const result = await applyExtractedUpdate({
        installRoot, stateDir, files: packageFiles("0.8"),
        fromVersion: "0.7", toVersion: "0.8" })
      expect(result.state).toBe("updated")
      expect(await readFile(join(stateDir, withLink,
        "extension/background.js"), "utf8")).toContain("0.6")
      expect((await lstat(join(stateDir, linkName)))
        .isSymbolicLink()).toBe(true)
      expect(await readFile(join(outside, "precious.txt"),
        "utf8")).toBe("precious\n")
    } finally { await rm(root, { recursive: true, force: true }) }
  }, 30_000)
})
