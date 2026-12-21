// Arena 403 human-clearance fixture in real Chromium: the page
// starts as a Cloudflare-style interstitial, the HUMAN (fixture)
// clears it, the site lands login UI then chat UI, and structural
// probing must report each transition without any plugin click,
// reload, or dispatch. Route-intercepted; no real Arena traffic.
import test from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { probeClearanceState, waitForHumanClearance }
  from "../../src/browser/human-clearance.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const CHALLENGE = `<!doctype html><title>Just a moment...</title>
  <h1>Performing security verification</h1>
  <iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge"
    style="width:320px;height:80px"></iframe>`
const LOGIN = `<!doctype html><title>Arena</title>
  <button>Log in</button><button>Continue with Google</button>`
const CHAT = `<!doctype html><title>Arena</title>
  <button>New Chat</button>
  <textarea aria-label="Ask anything"></textarea>
  <button aria-haspopup="dialog">Model</button>`
const DRIFT = `<!doctype html><title>Arena</title><p>blank</p>`

test("403 challenge -> cleared-login -> cleared-chat; drift blocked",
  async () => {
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext()
      await context.route("https://arena.ai/**", async (route) => {
        await route.fulfill({ status: 403, contentType: "text/html",
          body: CHALLENGE })
      })
      const page = await context.newPage()
      await page.goto("https://arena.ai/").catch(() => {})
      const site = siteById("arena")
      assert.equal((await probeClearanceState(page, site)).state, "challenge")

      // Human clears the check; site itself lands the login UI.
      const watching = waitForHumanClearance(page, site,
        { timeoutMs: 15_000, pollMs: 100 })
      await page.setContent(LOGIN)
      const cleared = await watching
      assert.equal(cleared.cleared, true)
      assert.equal(cleared.state, "cleared-login")

      await page.setContent(CHAT)
      assert.equal((await probeClearanceState(page, site)).state,
        "cleared-chat")

      await page.setContent(DRIFT)
      assert.equal((await probeClearanceState(page, site)).state,
        "unknown-drift")
      const timedOut = await waitForHumanClearance(page, site,
        { timeoutMs: 400, pollMs: 100 })
      assert.equal(timedOut.cleared, false)
      assert.equal(timedOut.state, "unknown-drift")
    } finally { await browser.close() }
  })
