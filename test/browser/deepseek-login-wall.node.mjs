// Real Chromium fixture mirroring the observed DeepSeek Chat
// sign-in page (public inspection 2026-12-21): /sign_in redirect
// target with phone/email + password fields, Log in, Log in with
// Google, Login with Apple, Forgot password, Sign up and a
// Terms/Privacy consent sentence; no guest composer or model UI.
// Local fixture only — no website, no login, no dispatch, no live
// claim. Proves the login wall is detected structurally and Observe
// never mistakes sign-in controls for an authenticated chat.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { detectDeepSeekLoginWall, observeAuthenticatedSession }
  from "../../src/browser/ui.mjs"
import { siteById } from "../../src/browser/sites.mjs"

const SIGN_IN_HTML = `<!doctype html><html><body>
  <label>Phone number / email address <input type="text"></label>
  <label>Password <input type="password"></label>
  <button aria-label=""></button>
  <button>Log in</button>
  <button>Log in with Google</button>
  <button>Login with Apple</button>
  <a href="#">Forgot password?</a>
  <a href="#">Sign up</a>
  <p>By continuing you agree to our <a href="#">Terms of Use</a>
     and <a href="#">Privacy Policy</a>.</p>
</body></html>`

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.MULTIVERSE_TEST_CHROMIUM
      || chromium.executablePath(),
    args: ["--disable-dev-shm-usage"]
  })
})
after(async () => { await browser?.close().catch(() => {}) })

async function signInPage() {
  const page = await browser.newPage()
  await page.route("https://chat.deepseek.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: SIGN_IN_HTML }))
  await page.goto("https://chat.deepseek.com/sign_in")
  return page
}

test("DeepSeek sign-in fixture is a login wall and Observe reports no chat controls", async () => {
  const page = await signInPage()
  try {
    assert.equal(await detectDeepSeekLoginWall(page), true)
    const observed = await observeAuthenticatedSession(page, siteById("deepseek"))
    assert.deepEqual(observed, { composer: false, send: false, newChat: false,
      picker: false, assistant: false, done: false, error: false, loginWall: true,
      gate: null })
  } finally { await page.close() }
})

test("a visible chat textarea means the page is not claimed as the login wall", async () => {
  const page = await signInPage()
  try {
    await page.evaluate(() => {
      const area = document.createElement("textarea")
      area.style.cssText = "width:300px;height:60px"
      document.body.append(area)
    })
    assert.equal(await detectDeepSeekLoginWall(page), false)
  } finally { await page.close() }
})
