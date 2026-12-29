import { test, expect } from "bun:test"
import { canCreateSymlink } from "../symlink-probe.mjs"
import { EventEmitter } from "node:events"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  browserLaunchArgs, devToolsActivePortMatches, launchIsolatedBrowser,
  validDevToolsVersion
} from "../../src/browser/cdp-launch.mjs"
import {
  browserCandidates, resolveBrowserExecutable
} from "../../src/browser/browser-executable.mjs"

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.kills = []
  child.kill = (signal) => {
    child.kills.push(signal ?? "SIGTERM")
    child.exitCode = 0
    queueMicrotask(() => child.emit("exit", 0, null))
    return true
  }
  child.exit = (code = 0) => {
    child.exitCode = code
    child.emit("exit", code, null)
  }
  return child
}

function fakeBrowser(child, sent) {
  const context = {
    pages: () => [],
    on: () => {},
    setDefaultTimeout: () => {}
  }
  return {
    contexts: () => [context],
    newBrowserCDPSession: async () => ({
      send: async (method, params) => {
        sent.push([method, params])
        if (method === "Browser.close") queueMicrotask(() => child.exit(0))
      }
    })
  }
}

const versionFor = (port) => ({
  Browser: "Chrome/159.0.0.0",
  webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test-id`
})

test("launch args are the ordinary browser plus loopback CDP only", () => {
  const args = browserLaunchArgs("/profiles/arena/id", 49152)
  expect(args).toEqual([
    "--user-data-dir=/profiles/arena/id",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=49152",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank"
  ])
  for (const banned of ["--enable-automation", "--remote-debugging-pipe",
    "--disable-blink-features=AutomationControlled", "--disable-extensions",
    "--password-store=basic", "--use-mock-keychain", "--no-sandbox",
    "--disable-web-security"])
    expect(args.join(" ")).not.toContain(banned)
})

test("DevTools identity check pins loopback, port and product", () => {
  expect(validDevToolsVersion(versionFor(49152), 49152)).toBe(true)
  expect(validDevToolsVersion(versionFor(49152), 49153)).toBe(false)
  expect(validDevToolsVersion({ Browser: "Chrome/1",
    webSocketDebuggerUrl: "ws://192.168.1.2:49152/devtools/browser/x" },
    49152)).toBe(false)
  expect(validDevToolsVersion({ Browser: "Evil/1",
    webSocketDebuggerUrl: "ws://127.0.0.1:49152/devtools/browser/x" },
    49152)).toBe(false)
  expect(validDevToolsVersion(null, 49152)).toBe(false)
})

test("direct launch attaches over loopback, denies downloads, close shuts browser", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    const child = fakeChild()
    const sent = []
    const spawns = []
    const context = await launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", platform: "linux", env: {},
      fileExists: async (path) => path === "/usr/bin/google-chrome",
      reservePortImpl: async () => 49152,
      spawnImpl: (exe, args, options) => {
        spawns.push([exe, args, options])
        return child
      },
      versionImpl: async (port) => {
        // The spawned browser publishes its profile proof; attach
        // requires it exact-matching the answering endpoint.
        await writeFile(join(dir, "DevToolsActivePort"),
          `${port}\n/devtools/browser/test-id\n`)
        return versionFor(port)
      },
      connectImpl: async (endpoint) => {
        expect(endpoint).toBe("http://127.0.0.1:49152")
        return fakeBrowser(child, sent)
      }
    })
    expect(spawns).toHaveLength(1)
    expect(spawns[0][0]).toBe("/usr/bin/google-chrome")
    expect(spawns[0][1]).toEqual(browserLaunchArgs(dir, 49152))
    expect(sent).toEqual([["Browser.setDownloadBehavior", { behavior: "deny" }]])
    await context.close()
    await context.close()
    expect(sent.filter(([method]) => method === "Browser.close")).toHaveLength(1)
    expect(child.exitCode).toBe(0)
    expect(child.kills).toEqual([])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("missing installed browser is named for the Edge fallback decision", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", fileExists: async () => false,
      spawnImpl: () => { throw new Error("must not spawn") }
    })).rejects.toThrow("BROWSER_EXECUTABLE_MISSING")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("profile already open elsewhere fails once, never a second window", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    let spawns = 0
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", timeoutMs: 2_000,
      fileExists: async () => true,
      reservePortImpl: async () => 49152,
      spawnImpl: () => {
        spawns++
        const child = fakeChild()
        queueMicrotask(() => child.exit(0))
        return child
      },
      versionImpl: async () => null,
      connectImpl: async () => { throw new Error("must not connect") }
    })).rejects.toThrow("ProcessSingleton")
    expect(spawns).toBe(1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("untrusted endpoint identity is refused and the child is stopped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    const children = []
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", timeoutMs: 250,
      fileExists: async () => true,
      reservePortImpl: async () => 49152,
      spawnImpl: () => { const child = fakeChild(); children.push(child); return child },
      versionImpl: async () => ({ Browser: "Evil/1",
        webSocketDebuggerUrl: "ws://127.0.0.1:49152/devtools/browser/x" }),
      connectImpl: async () => { throw new Error("must not connect") }
    })).rejects.toThrow("did not answer")
    expect(children.length).toBeGreaterThan(0)
    for (const child of children) expect(child.exitCode).toBe(0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test.skipIf(!canCreateSymlink)("planted DevToolsActivePort symlink refuses the launch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    await symlink(join(dir, "elsewhere"), join(dir, "DevToolsActivePort"))
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", fileExists: async () => true,
      spawnImpl: () => { throw new Error("must not spawn") }
    })).rejects.toThrow("unsafe DevToolsActivePort")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("windows candidates resolve installed Chrome and Edge", async () => {
  const env = { ProgramFiles: "C:\\Program Files",
    LOCALAPPDATA: "C:\\Users\\owner\\AppData\\Local", PATH: "" }
  const candidates = browserCandidates("win32", env)
  expect(candidates.chrome[0])
    .toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")
  expect(candidates.msedge[0])
    .toBe("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe")
  const edge = await resolveBrowserExecutable({ channel: "msedge",
    platform: "win32", env,
    fileExists: async (path) => path === candidates.msedge[0] })
  expect(edge).toBe(candidates.msedge[0])
  const missing = await resolveBrowserExecutable({ channel: "chrome",
    platform: "win32", env, fileExists: async () => false })
  expect(missing).toBeNull()
})

test("DevToolsActivePort exact match pins port and browser id", () => {
  const version = versionFor(49152)
  expect(devToolsActivePortMatches(
    "49152\n/devtools/browser/test-id\n", 49152, version)).toBe(true)
  expect(devToolsActivePortMatches(
    "49153\n/devtools/browser/test-id\n", 49152, version)).toBe(false)
  expect(devToolsActivePortMatches(
    "49152\n/devtools/browser/other-id\n", 49152, version)).toBe(false)
  expect(devToolsActivePortMatches("49152\n", 49152, version)).toBe(false)
  expect(devToolsActivePortMatches("", 49152, version)).toBe(false)
})

test("endpoint answering for a dead child is refused, never attached", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    const child = fakeChild()
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", timeoutMs: 2_000,
      fileExists: async () => true,
      reservePortImpl: async () => 49152,
      spawnImpl: () => child,
      versionImpl: async (port) => {
        // Port answers, but the spawned child has already exited:
        // the endpoint belongs to whoever won the bind race.
        child.exitCode = 0
        return versionFor(port)
      },
      connectImpl: async () => { throw new Error("must not connect") }
    })).rejects.toThrow("did not match the spawned browser")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("DevToolsActivePort mismatch refuses; exact match attaches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-"))
  try {
    // Mismatch retries on a fresh port with a fresh child each
    // attempt (a real spawn never returns the stopped process).
    const children = []
    await expect(launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", timeoutMs: 2_000,
      fileExists: async () => true,
      reservePortImpl: async () => 49152,
      spawnImpl: () => {
        const child = fakeChild()
        children.push(child)
        return child
      },
      versionImpl: async (port) => {
        await writeFile(join(dir, "DevToolsActivePort"),
          `${port}\n/devtools/browser/someone-else\n`)
        return versionFor(port)
      },
      connectImpl: async () => { throw new Error("must not connect") }
    })).rejects.toThrow("did not match the spawned browser")
    expect(children.length).toBeGreaterThan(0)
    for (const child of children) expect(child.exitCode).toBe(0)

    const child2 = fakeChild()
    const sent = []
    const context = await launchIsolatedBrowser({
      profileDir: dir, channel: "chrome", timeoutMs: 2_000,
      fileExists: async () => true,
      reservePortImpl: async () => 49152,
      spawnImpl: () => child2,
      versionImpl: async (port) => {
        await writeFile(join(dir, "DevToolsActivePort"),
          `${port}\n/devtools/browser/test-id\n`)
        return versionFor(port)
      },
      connectImpl: async () => fakeBrowser(child2, sent)
    })
    await context.close()
    expect(child2.exitCode).toBe(0)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
