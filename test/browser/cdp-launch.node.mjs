// Real-browser fixture for the direct-launch + loopback CDP
// architecture: the installed/bundled Chromium binary is started as
// an ordinary visible process on an isolated profile (never the
// everyday profile), Playwright attaches over 127.0.0.1 CDP, and
// context.close() must shut the browser process down. Local data
// page only — no website, no login, no live claim. Headed by
// design, so it skips where no display exists (CI browser shards);
// run it on a desktop or under xvfb-run.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { launchIsolatedBrowser } from "../../src/browser/cdp-launch.mjs"

const headed = process.platform !== "linux"
  || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

test("direct launch + CDP attach + close on isolated profile",
  { skip: !headed && "no display for the headed browser" }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "maxrouter-cdp-real-"))
    try {
      const context = await launchIsolatedBrowser({
        profileDir: dir, channel: "chromium" })
      const page = context.pages()[0] ?? await context.newPage()
      await page.goto("data:text/html,<title>cdp</title>ok")
      assert.equal(await page.title(), "cdp")
      assert.equal(page.viewportSize(), null)
      await context.addCookies([{ name: "fixture", value: "1",
        url: "https://example.invalid/" }])
      assert.equal((await context.cookies("https://example.invalid/")).length, 1)
      let closed = false
      context.on("close", () => { closed = true })
      await context.close()
      assert.equal(closed, true)
      // The profile is free again immediately: a second launch on
      // the same isolated directory succeeds and closes cleanly.
      const again = await launchIsolatedBrowser({
        profileDir: dir, channel: "chromium" })
      await again.close()
    } finally {
      await rm(dir, { recursive: true, force: true,
        maxRetries: 5, retryDelay: 200 })
    }
  })
