import { describe, expect, test } from "bun:test"
import {
  chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink,
  writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { canCreateSymlink } from "../symlink-probe.mjs"
import {
  EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES,
  existingBrowserRegistryFileBody, existingBrowserWrapperBody,
  rollbackExistingBrowserSetup, setupAncestorPaths,
  setupExistingBrowser
} from "../../src/browser/existing-browser-setup.mjs"

// Regression coverage for the setup audit: Windows ancestor
// enumeration, non-ASCII wrapper/registry encodings, exact-mode
// atomic rollback with surfaced failures, and pre-write validation
// of the Node executable, the native-host script and backup size.

const withTemp = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-setup-audit-"))
  try { return await fn(dir) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
const setupArgs = (dir, extra = {}) => ({
  env: { MAXROUTER_CONFIG_DIR: join(dir, "config") },
  home: join(dir, "home"), platform: process.platform,
  execPath: process.execPath, packageRoot: process.cwd(), ...extra
})
const modeOf = async (path) => (await stat(path)).mode & 0o777

describe("setup ancestor enumeration", () => {
  test("drive-letter ancestors keep the drive root, never drive-relative", () => {
    expect(setupAncestorPaths(
      "C:\\Users\\Ali\\.local\\share\\maxrouter\\config", "win32"))
      .toEqual([
        "C:\\Users", "C:\\Users\\Ali", "C:\\Users\\Ali\\.local",
        "C:\\Users\\Ali\\.local\\share",
        "C:\\Users\\Ali\\.local\\share\\maxrouter",
        "C:\\Users\\Ali\\.local\\share\\maxrouter\\config"
      ])
    // Forward-slash input normalizes to the same ancestors.
    expect(setupAncestorPaths("C:/Users/Ali/config", "win32"))
      .toEqual(["C:\\Users", "C:\\Users\\Ali", "C:\\Users\\Ali\\config"])
  })
  test("UNC and extended-length ancestors keep their share root", () => {
    expect(setupAncestorPaths(
      "\\\\server\\share\\dir\\config", "win32"))
      .toEqual([
        "\\\\server\\share\\dir", "\\\\server\\share\\dir\\config"
      ])
    expect(setupAncestorPaths("\\\\?\\C:\\Users\\Ali\\config", "win32"))
      .toEqual([
        "\\\\?\\C:\\Users", "\\\\?\\C:\\Users\\Ali",
        "\\\\?\\C:\\Users\\Ali\\config"
      ])
  })
  test("POSIX ancestors and relative refusal", () => {
    expect(setupAncestorPaths("/home/ali/.local/share/maxrouter/config", "linux"))
      .toEqual([
        "/home", "/home/ali", "/home/ali/.local",
        "/home/ali/.local/share", "/home/ali/.local/share/maxrouter",
        "/home/ali/.local/share/maxrouter/config"
      ])
    expect(() => setupAncestorPaths("Users\\Ali\\config", "win32"))
      .toThrow("EXISTING_BROWSER_HOST_PATH_INVALID")
    expect(() => setupAncestorPaths("home/ali/config", "linux"))
      .toThrow("EXISTING_BROWSER_HOST_PATH_INVALID")
  })
})

describe("non-ASCII wrapper and registry encodings", () => {
  // Escaped Unicode literals: a profile path cmd's OEM codepage
  // cannot represent (e-acute, CJK, Arabic-script letter).
  const execPath = "C:\\Users\\caf\u00e9-\u7528\u6237\\node\\node.exe"
  const hostScript = "C:\\Users\\caf\u00e9-\u7528\u6237\\maxrouter\\bin\\maxrouter-native-host.mjs"
  test(".bat switches cmd to UTF-8 before any non-ASCII byte, no BOM", () => {
    const body = existingBrowserWrapperBody(
      { platform: "win32", execPath, hostScript })
    const bytes = Buffer.from(body, "utf8")
    // A UTF-8 BOM would garble the first line and not switch cmd.
    expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf])
    expect(body.startsWith("@echo off\r\nchcp 65001 >nul\r\n")).toBe(true)
    // The codepage switch precedes the first non-ASCII byte.
    const switchAt = bytes.indexOf("chcp 65001")
    const pathAt = bytes.indexOf(Buffer.from(execPath, "utf8"))
    expect(switchAt).toBeGreaterThanOrEqual(0)
    expect(pathAt).toBeGreaterThan(switchAt)
    expect(body).toContain(`"${execPath}" "${hostScript}" %*\r\n`)
  })
  test(".reg is UTF-16LE with BOM and decodes to the exact registry text", () => {
    const manifestPath =
      "C:\\Users\\caf\u00e9-\u7528\u6237\\.local\\share\\maxrouter\\config\\com.maxrouter.browser.json"
    const bytes = existingBrowserRegistryFileBody(
      { browser: "edge", manifestPath })
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe])
    expect(bytes.length % 2).toBe(0)
    expect(bytes.subarray(2).toString("utf16le")).toBe(
      "Windows Registry Editor Version 5.00\r\n\r\n"
      + "[HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts"
      + "\\com.maxrouter.browser]\r\n"
      + `@="${manifestPath.replaceAll("\\", "\\\\")}"\r\n`)
    const chrome = existingBrowserRegistryFileBody(
      { browser: "chrome", manifestPath })
    expect(chrome.subarray(2).toString("utf16le"))
      .toContain("SOFTWARE\\Google\\Chrome\\NativeMessagingHosts")
  })
  test("POSIX wrapper shape is unchanged", () => {
    expect(existingBrowserWrapperBody({
      platform: "linux", execPath: "/usr/bin/node",
      hostScript: "/pkg/bin/maxrouter-native-host.mjs"
    })).toBe("#!/bin/sh\nexec '/usr/bin/node' "
      + "'/pkg/bin/maxrouter-native-host.mjs' \"$@\"\n")
  })
})

describe("setup validates before writing", () => {
  test("missing Node executable refuses precisely, writes nothing", async () => {
    await withTemp(async (dir) => {
      await expect(setupExistingBrowser(setupArgs(dir, {
        execPath: join(dir, "no-such-node")
      }))).rejects.toThrow(/Node executable.*does not exist/)
      expect(await readdir(dir)).toEqual([])
    })
  })
  test("directory as Node executable refuses precisely", async () => {
    await withTemp(async (dir) => {
      await expect(setupExistingBrowser(setupArgs(dir, {
        execPath: dir
      }))).rejects.toThrow(/Node executable.*not a regular file/)
      expect(await readdir(dir)).toEqual([])
    })
  })
  test.skipIf(process.platform === "win32")(
    "non-executable Node file refuses precisely", async () => {
      await withTemp(async (dir) => {
        const fakeNode = join(dir, "node")
        await writeFile(fakeNode, "not a binary\n", { mode: 0o644 })
        await chmod(fakeNode, 0o644)
        await expect(setupExistingBrowser(setupArgs(dir, {
          execPath: fakeNode
        }))).rejects.toThrow(/Node executable.*not executable/)
        expect(await readdir(dir)).toEqual(["node"])
      })
    })
  test("missing native-host script refuses precisely, writes nothing", async () => {
    await withTemp(async (dir) => {
      const packageRoot = join(dir, "empty-package")
      await mkdir(packageRoot)
      await expect(setupExistingBrowser(setupArgs(dir, { packageRoot })))
        .rejects.toThrow(/native-host script.*does not exist/)
      expect(await readdir(dir)).toEqual(["empty-package"])
    })
  })
  test("oversized existing target refuses before writing, file intact", async () => {
    await withTemp(async (dir) => {
      const config = join(dir, "config")
      await mkdir(config, { recursive: true })
      const tokenFile = join(config, "existing-browser.token")
      const planted = Buffer.alloc(
        EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES + 1, 0x61)
      await writeFile(tokenFile, planted)
      await expect(setupExistingBrowser(setupArgs(dir)))
        .rejects.toThrow(new RegExp(
          `existing-browser\\.token.*larger than ${EXISTING_BROWSER_SETUP_TARGET_MAX_BYTES} bytes`))
      expect((await stat(tokenFile)).size).toBe(planted.length)
      expect(await readdir(config)).toEqual(["existing-browser.token"])
    })
  })
})

describe("setup rollback", () => {
  test.skipIf(process.platform === "win32" || !canCreateSymlink)(
    "failure restores exact prior bytes and modes, wrapper stays 0700",
    async () => {
      await withTemp(async (dir) => {
        const config = join(dir, "config")
        await mkdir(config, { recursive: true })
        const tokenFile = join(config, "existing-browser.token")
        const wrapper = join(config, "maxrouter-native-host.sh")
        const manifest = join(config, "com.maxrouter.browser.json")
        // Loose planted token is rotated, then must come back exact.
        await writeFile(tokenFile, "planted-token\n", { mode: 0o644 })
        await chmod(tokenFile, 0o644)
        await writeFile(wrapper, "#!/bin/sh\n# old wrapper\n", { mode: 0o700 })
        await chmod(wrapper, 0o700)
        await writeFile(manifest, "{\"old\":true}\n", { mode: 0o640 })
        await chmod(manifest, 0o640)
        // The browser manifest directory ancestor is a symlink, so
        // setup fails after token/wrapper/manifest were written.
        const home = join(dir, "home")
        const elsewhere = join(dir, "elsewhere")
        await mkdir(join(home, ".config"), { recursive: true })
        await mkdir(elsewhere)
        await symlink(elsewhere, join(home, ".config", "google-chrome"),
          "junction")
        await expect(setupExistingBrowser(setupArgs(dir, {
          home, platform: "linux"
        }))).rejects.toThrow(/ancestor is a symlink/)
        expect(await readFile(tokenFile, "utf8")).toBe("planted-token\n")
        expect(await modeOf(tokenFile)).toBe(0o644)
        expect(await readFile(wrapper, "utf8"))
          .toBe("#!/bin/sh\n# old wrapper\n")
        expect(await modeOf(wrapper)).toBe(0o700)
        expect(await readFile(manifest, "utf8")).toBe("{\"old\":true}\n")
        expect(await modeOf(manifest)).toBe(0o640)
        // Atomic writes leave no temp files behind.
        expect((await readdir(config)).sort()).toEqual([
          "com.maxrouter.browser.json", "existing-browser.token",
          "maxrouter-native-host.sh"
        ])
        expect(await readdir(elsewhere)).toEqual([])
      })
    })
  test("rollback failures are collected precisely, others still restore", async () => {
    await withTemp(async (dir) => {
      const restorable = join(dir, "maxrouter-native-host.sh")
      await writeFile(restorable, "partial setup\n", { mode: 0o600 })
      const blockedDir = join(dir, "com.maxrouter.browser.json")
      await mkdir(blockedDir)
      const stuckDir = join(dir, "existing-browser.token")
      await mkdir(stuckDir)
      await writeFile(join(stuckDir, "child"), "x")
      const untouched = join(dir, "untouched.txt")
      await writeFile(untouched, "keep\n")
      const backup = new Map([
        [restorable, { body: Buffer.from("#!/bin/sh\n# prior\n"), mode: 0o700 }],
        [blockedDir, { body: Buffer.from("{}\n"), mode: 0o600 }],
        [stuckDir, { body: null, mode: null }],
        [untouched, { body: Buffer.from("other\n"), mode: 0o600 }]
      ])
      const failures = await rollbackExistingBrowserSetup(
        backup, [restorable, blockedDir, stuckDir])
      expect(failures.map((f) => f.name).sort()).toEqual([
        "com.maxrouter.browser.json", "existing-browser.token"
      ])
      for (const failure of failures)
        expect(failure.code).toBeTruthy()
      expect(failures.find(
        (f) => f.name === "com.maxrouter.browser.json").code)
        .toBe("EXISTING_BROWSER_HOST_PATH_INVALID")
      // The restorable target came back at its prior mode, and the
      // target this run never wrote was not touched.
      expect(await readFile(restorable, "utf8")).toBe("#!/bin/sh\n# prior\n")
      if (process.platform !== "win32")
        expect(await modeOf(restorable)).toBe(0o700)
      expect(await readFile(untouched, "utf8")).toBe("keep\n")
    })
  })
  test.skipIf(process.platform === "win32")(
    "successful setup is atomic-shaped: exact modes, no temp files, token kept",
    async () => {
      await withTemp(async (dir) => {
        const result = await setupExistingBrowser(setupArgs(dir, {
          platform: "linux"
        }))
        const config = join(dir, "config")
        expect((await readdir(config)).sort()).toEqual([
          "com.maxrouter.browser.json", "existing-browser.token",
          "maxrouter-native-host.sh"
        ])
        expect(await modeOf(join(config, "existing-browser.token")))
          .toBe(0o600)
        expect(await modeOf(join(config, "maxrouter-native-host.sh")))
          .toBe(0o700)
        expect(await modeOf(result.manifestPath)).toBe(0o600)
        const token = await readFile(
          join(config, "existing-browser.token"), "utf8")
        await setupExistingBrowser(setupArgs(dir, { platform: "linux" }))
        expect(await readFile(join(config, "existing-browser.token"), "utf8"))
          .toBe(token)
      })
    })
})
