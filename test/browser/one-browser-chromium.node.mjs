// Real Chromium fixture for the one-browser gate: persistent
// profile isolation across an account switch and crash recovery.
// Local fixture only — no website, no login, no live claim. Set
// MULTIVERSE_TEST_CHROMIUM or install with
// npx playwright-core install chromium.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { mkdtemp, readdir, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "../../src/browser/runtime.mjs"
import { newProfileId } from "../../src/browser/profiles.mjs"

let root
let previousBrowserDir
const runtimes = []
function makeRuntime(site) {
  const runtime = new BrowserRuntime(site)
  runtime.contextLauncher = (path) => chromium.launchPersistentContext(path, {
    headless: true,
    executablePath: process.env.MULTIVERSE_TEST_CHROMIUM
      || chromium.executablePath(),
    args: ["--disable-dev-shm-usage"]
  })
  runtimes.push(runtime)
  return runtime
}
const cookieValue = async (context) =>
  (await context.cookies("https://example.invalid/"))
    .find((cookie) => cookie.name === "fixture")?.value ?? null

before(async () => {
  root = await mkdtemp(join(tmpdir(), "maxrouter-one-browser-chromium-"))
  previousBrowserDir = process.env.MAXROUTER_BROWSER_DIR
  process.env.MAXROUTER_BROWSER_DIR = root
})
after(async () => {
  while (runtimes.length) await runtimes.pop().dispose().catch(() => {})
  if (previousBrowserDir === undefined) delete process.env.MAXROUTER_BROWSER_DIR
  else process.env.MAXROUTER_BROWSER_DIR = previousBrowserDir
})

test("account switch closes the previous persistent profile; cookies stay isolated and persist", async () => {
  const runtime = makeRuntime("duckai")
  const first = newProfileId()
  const second = newProfileId()
  const firstContext = await runtime.context(first, { create: true })
  await firstContext.addCookies([{ name: "fixture", value: "first-account",
    domain: "example.invalid", path: "/", expires: Date.now() / 1000 + 3600 }])
  const secondContext = await runtime.context(second, { create: true })
  assert.deepEqual([...runtime.contexts.keys()], [second])
  assert.equal(await cookieValue(secondContext), null)
  await secondContext.addCookies([{ name: "fixture", value: "second-account",
    domain: "example.invalid", path: "/", expires: Date.now() / 1000 + 3600 }])
  const reopened = await runtime.context(first)
  assert.deepEqual([...runtime.contexts.keys()], [first])
  assert.equal(await cookieValue(reopened), "first-account")
})

test("browser process crash: state cleans up and reopen recovers the same profile", async (t) => {
  if (process.platform !== "linux") return t.skip("crash kill uses /proc")
  const runtime = makeRuntime("g4f")
  const profile = newProfileId()
  const context = await runtime.context(profile, { create: true })
  // Profile marker in localStorage on a routed fixture origin.
  // (A persistent cookie's on-disk value is encrypted and its
  // flush timing is Chromium-internal; localStorage proves the
  // same profile directory was recovered, which is the product
  // claim. Cookie isolation/persistence is covered above.)
  await context.route("https://example.invalid/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>fixture</title>" }))
  const markerPage = context.pages()[0] || await context.newPage()
  await markerPage.goto("https://example.invalid/")
  await markerPage.evaluate(() =>
    localStorage.setItem("fixture", "survives-crash"))
  // Wait until the marker is flushed into the profile on disk;
  // killing inside the flush window tests write timing, not
  // profile recovery.
  const flushDeadline = Date.now() + 20_000
  for (;;) {
    let flushed = false
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) await walk(path)
        else if ((await readFile(path).catch(() => Buffer.alloc(0)))
          .includes("survives-crash")) flushed = true
      }
    }
    await walk(join(root, "g4f", profile))
    if (flushed || Date.now() >= flushDeadline) break
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  runtime.connectedPages.set(profile, context.pages()[0])
  // Find the browser main process by its user-data-dir (Playwright
  // does not expose the persistent-context process) and SIGKILL it:
  // a real crash, not a graceful close.
  const profileDir = join(root, "g4f", profile)
  let pid = null
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue
    const cmdline = await readFile(join("/proc", entry, "cmdline"), "utf8")
      .catch(() => "")
    if (cmdline.includes(profileDir) && !cmdline.includes("--type=")) {
      pid = Number(entry)
      break
    }
  }
  if (!pid) return t.skip("browser main process not found in /proc")
  process.kill(pid, "SIGKILL")
  const deadline = Date.now() + 10_000
  while (runtime.contexts.has(profile) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(runtime.contexts.has(profile), false,
    "crashed context must be removed from the open-window registry")
  assert.equal(runtime.connectedPages.has(profile), false,
    "stale anchor must not survive a crash")
  const recovered = await runtime.context(profile)
  assert.deepEqual([...runtime.contexts.keys()], [profile])
  await recovered.route("https://example.invalid/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>fixture</title>" }))
  const recoveredPage = recovered.pages()[0] || await recovered.newPage()
  await recoveredPage.goto("https://example.invalid/")
  assert.equal(await recoveredPage.evaluate(() =>
    localStorage.getItem("fixture")), "survives-crash")
})
