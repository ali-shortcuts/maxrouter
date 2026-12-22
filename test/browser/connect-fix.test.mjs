import { test, expect } from "bun:test"
import { mkdtemp, realpath, rm, readdir, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { siteById } from "../../src/browser/sites.mjs"

async function withRoot(check) {
  const previous = process.env.MULTIVERSE_BROWSER_DIR
  const previousMax = process.env.MAXROUTER_BROWSER_DIR
  const root = await realpath(await mkdtemp(join(tmpdir(), "maxrouter-connect-fix-")))
  // Pin both spellings: MAXROUTER_BROWSER_DIR wins in profileRoot(),
  // so a leaked value from another test file must not redirect this
  // root (CI failure: marker written under the leaked root).
  process.env.MULTIVERSE_BROWSER_DIR = root
  process.env.MAXROUTER_BROWSER_DIR = root
  try { await check(root) } finally {
    if (previous === undefined) delete process.env.MULTIVERSE_BROWSER_DIR
    else process.env.MULTIVERSE_BROWSER_DIR = previous
    if (previousMax === undefined) delete process.env.MAXROUTER_BROWSER_DIR
    else process.env.MAXROUTER_BROWSER_DIR = previousMax
    await rm(root, { recursive: true, force: true })
  }
}
function fakeContext(siteId, status = 200) {
  const target = siteById(siteId)
  const page = { url: () => target.url, goto: async () => ({ status: () => status }),
    bringToFront: async () => { page.front = (page.front || 0) + 1 },
    locator: () => ({ filter: () => ({ count: async () => 0 }) }) }
  const pages = [page]
  return { pages: () => pages, newPage: async () => {
      const helper = { url: () => helper.target || "about:blank",
        goto: async (url) => { helper.target = url; return { status: () => 200 } },
        bringToFront: async () => {}, close: async () => { helper.closed = true },
        once: () => {}, off: () => {} }
      pages.push(helper); return helper
    }, close: async () => {}, once: () => {}, off: () => {},
    setDefaultTimeout: () => {}, on: () => {} }
}

test("403 navigation keeps setup flow and window open instead of tearing down", async () => {
  await withRoot(async () => {
    const runtime = new BrowserRuntime("arena")
    runtime.context = async () => fakeContext("arena", 403)
    const flow = await runtime.authorize("browser")
    expect(flow.url).toBe("")
    expect(flow.instructions).toContain("ONE MaxRouter window with TWO tabs")
    expect(flow.instructions).toContain("BROWSER_ACCESS_DENIED")
    for (const helper of runtime.helpers) helper.cancel()
    await expect(flow.callback()).rejects.toThrow("BROWSER_SIGN_IN_CANCELLED")
    await runtime.dispose()
  })
})

test("unconfigured launch falls back chrome to msedge when Chrome missing", async () => {
  await withRoot(async () => {
    const runtime = new BrowserRuntime("duckai")
    const channels = []
    runtime.contextLauncher = async (path, options) => {
      channels.push(options.channel)
      if (options.channel === "chrome") throw new Error("Executable doesn't exist at C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe")
      return fakeContext("duckai")
    }
    const flow = await runtime.authorize("browser")
    expect(channels).toEqual(["chrome", "msedge"])
    expect(flow.url).toBe("")
    expect(flow.instructions).toContain("ONE MaxRouter window with TWO tabs")
    for (const helper of runtime.helpers) helper.cancel()
    await flow.callback().catch(() => {})
    await runtime.dispose()
  })
})

test("mapping-required setup profile is preserved on cancel for later mapping", async () => {
  await withRoot(async (root) => {
    const runtime = new BrowserRuntime("arena")
    runtime.context = async (profile) => { await mkdir(join(root, "arena", profile), { recursive: true }); return fakeContext("arena") }
    const flow = await runtime.authorize("browser")
    for (const helper of runtime.helpers) helper.cancel()
    await flow.callback().catch(() => {})
    const entries = await readdir(join(root, "arena")).catch(() => [])
    // One preserved profile + its reuse marker; the next Connect
    // reuses that profile instead of orphaning it.
    expect(entries.sort()).toEqual([entries.find((e) => e !== "mapping-profile.json"), "mapping-profile.json"].sort())
    const flow2 = await runtime.authorize("browser")
    for (const helper of runtime.helpers) helper.cancel()
    await flow2.callback().catch(() => {})
    const entries2 = await readdir(join(root, "arena")).catch(() => [])
    expect(entries2.sort()).toEqual(entries.sort())
    await runtime.dispose()
  })
})

test("launch failure names exact cause without leaking raw error paths", async () => {
  const { launchFailureDetail } = await import("../../src/browser/runtime.mjs")
  expect(launchFailureDetail(new Error("FATAL: Socket path too long: /very/long/path/SingletonSocket")))
    .toContain("TMPDIR to a short path")
  expect(launchFailureDetail(new Error("Looks like you launched a headed browser without having a XServer running")))
    .toContain("no graphical display")
  expect(launchFailureDetail(new Error("Failed to create a ProcessSingleton for your profile directory")))
    .toContain("still locked")
  expect(launchFailureDetail(new Error("Chromium sandboxing failed!")))
    .toContain("sandbox could not start")
  expect(launchFailureDetail(new Error("spawn /usr/bin/microsoft-edge ENOENT")))
    .toContain("executable was not found")
  expect(launchFailureDetail(new Error("something else entirely"))).toBeNull()
  await withRoot(async () => {
    const runtime = new BrowserRuntime("arena", { channel: "msedge" })
    runtime.contextLauncher = async () => {
      throw new Error("Socket path too long: /home/someone/secret-long-path/SingletonSocket")
    }
    const failure = await runtime.authorize("browser").catch((error) => error)
    expect(String(failure.message)).toContain("BROWSER_LAUNCH_FAILED")
    expect(String(failure.message)).toContain("Exact cause:")
    expect(String(failure.message)).not.toContain("secret-long-path")
    await runtime.dispose()
  })
})
