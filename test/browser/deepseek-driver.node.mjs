// Real Chromium fixture mirroring the signed-in DeepSeek Chat
// evidence (2026-12-21): no model selector, DeepThink/Search
// styling-only toggles (Search blue/on by default), Message DeepSeek
// composer, New chat generic, unnamed attachment/send, typing dots,
// done action row with Read aloud + Usage cost, duplicated message
// text. Local fixture only — no website, no login, no live claim.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import {
  discoverDeepSeekModels, selectDeepSeekMode, sendDeepSeekChat,
  freshDeepSeekChat, observeDeepSeekSurface
} from "../../src/browser/deepseek-driver.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { DEEPSEEK_SIGNED_IN_HTML as HTML }
  from "../fixtures/deepseek-signed-in-fixture.mjs"

let browser
before(async () => {
  browser = await chromium.launch({ headless: true,
    executablePath: process.env.MAXROUTER_TEST_CHROMIUM
      || chromium.executablePath(),
    args: ["--disable-dev-shm-usage"] })
})
after(async () => { await browser?.close().catch(() => {}) })

async function fixturePage() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.route("https://chat.deepseek.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: HTML }))
  await page.goto("https://chat.deepseek.com/")
  return page
}
const site = siteById("deepseek")
const rowFor = (rows, value) =>
  [...rows.values()].find((row) => row.value === value)

test("discovery lists four toggle modes only on the signed-in surface", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    assert.equal(rows.size, 4)
    const scan = await observeDeepSeekSurface(page)
    assert.equal(scan.searchState, "on")
    assert.equal(scan.deepThinkState, "off")
    assert.equal(await page.evaluate(() => window.__dispatches), 0)
  } finally { await page.close() }
})

test("mode selection clicks only mismatched toggles and verifies styling", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    const deepThink = rowFor(rows, "deepseek-chat:search-off+deepthink-on")
    await selectDeepSeekMode(page, deepThink)
    const scan = await observeDeepSeekSurface(page)
    assert.equal(scan.deepThinkState, "on")
    assert.equal(scan.searchState, "off")
    await assert.rejects(
      selectDeepSeekMode(page, rowFor(rows,
        "deepseek-chat:search-on+deepthink-off"), { preserveCurrent: true }),
      /BROWSER_MODEL_IDENTITY_DRIFT/)
  } finally { await page.close() }
})

test("chat + follow-up dispatch once each and dedupe duplicated answer text", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    const model = rowFor(rows, "deepseek-chat:search-on+deepthink-off")
    await selectDeepSeekMode(page, model)
    const first = await sendDeepSeekChat(page, site, {
      prompt: "Reply with exactly MAXROUTER-DEEPSEEK-OK",
      expectedAnswers: 0, expectedModel: model, timeoutMs: 15_000 })
    assert.equal(first, "MAXROUTER-DEEPSEEK-OK")
    const second = await sendDeepSeekChat(page, site, {
      prompt: "Reply with exactly MAXROUTER-DEEPSEEK-FOLLOWUP",
      expectedAnswers: 1, expectedModel: model, timeoutMs: 15_000 })
    assert.equal(second, "MAXROUTER-DEEPSEEK-FOLLOWUP")
    assert.equal(await page.evaluate(() => window.__dispatches), 2)
    await freshDeepSeekChat(page, site)
    const scan = await observeDeepSeekSurface(page)
    assert.equal(scan.doneCount, 0)
  } finally { await page.close() }
})

test("ambiguous toggle styling fails closed; third row icon tolerated, unknown rightmost icon fails closed, zero dispatch", async () => {
  const page = await fixturePage()
  try {
    await page.evaluate(() => {
      const toggle = document.querySelector("#search")
      toggle.classList.remove("on")
      toggle.style.color = "rgb(220,38,38)"
      toggle.style.borderColor = "rgb(220,38,38)"
    })
    await assert.rejects(discoverDeepSeekModels(page), /BROWSER_LAYOUT_CHANGED/)
    await page.evaluate(() => {
      const toggle = document.querySelector("#search")
      toggle.style.color = ""; toggle.style.borderColor = ""
      toggle.classList.add("on")
      const extra = document.createElement("button")
      extra.className = "icon"
      document.querySelector("#send").before(extra)
    })
    // A third unnamed row icon left of attachment+send is the
    // tolerated live shape (2026-12-25 unnamed-buttons streak);
    // send stays the unique rightmost row icon.
    assert.equal((await discoverDeepSeekModels(page)).size, 4)
    await page.evaluate(() => {
      const voice = document.createElement("button")
      voice.className = "icon"
      voice.setAttribute("aria-label", "Voice input")
      document.querySelector("#send").after(voice)
    })
    // An unknown-named icon right of send makes send unproven:
    // fail closed, never click by position alone.
    await assert.rejects(discoverDeepSeekModels(page), /BROWSER_LAYOUT_CHANGED/)
    assert.equal(await page.evaluate(() => window.__dispatches), 0)
  } finally { await page.close() }
})

test("quota gate after dispatch is a precise rate-limit stop, never resent", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    const model = rowFor(rows, "deepseek-chat:search-on+deepthink-off")
    await page.evaluate(() => { window.__gate = "Daily usage limit reached" })
    await assert.rejects(sendDeepSeekChat(page, site, {
      prompt: "hello", expectedAnswers: 0, expectedModel: model,
      timeoutMs: 15_000 }), /BROWSER_RATE_LIMITED/)
    assert.equal(await page.evaluate(() => window.__dispatches), 1)
  } finally { await page.close() }
})

test("partial answer without action row never completes as final", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    const model = rowFor(rows, "deepseek-chat:search-on+deepthink-off")
    await page.evaluate(() => { window.__delay = 60_000 })
    await assert.rejects(sendDeepSeekChat(page, site, {
      prompt: "hello", expectedAnswers: 0, expectedModel: model,
      timeoutMs: 2500 }), /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(await page.evaluate(() => window.__dispatches), 1)
  } finally { await page.close() }
})

test("login gate after dispatch is dispatched, never resumable-as-undispatched", async () => {
  const page = await fixturePage()
  try {
    const rows = await discoverDeepSeekModels(page)
    const model = rowFor(rows, "deepseek-chat:search-on+deepthink-off")
    await page.evaluate(() => { window.__gate = "Please log in to continue" })
    const error = await sendDeepSeekChat(page, site, {
      prompt: "hello", expectedAnswers: 0, expectedModel: model,
      timeoutMs: 15_000 }).then(() => null, (e) => e)
    assert.match(error?.message ?? "", /BROWSER_LOGIN_REQUIRED/)
    assert.equal(error?.dispatched, true)
    assert.notEqual(error?.notDispatched, true)
    assert.equal(await page.evaluate(() => window.__dispatches), 1)
  } finally { await page.close() }
})

test("terms overlay is a precise human stop, never clicked, zero dispatch", async () => {
  const page = await fixturePage()
  try {
    await page.evaluate(() => {
      window.__termsClicked = 0
      const dialog = document.createElement("div")
      dialog.setAttribute("role", "dialog")
      dialog.style.cssText = "position:fixed;inset:200px;background:#fff"
      dialog.innerHTML = "<p>We updated our Terms of Service. "
        + "Please review the terms to continue.</p>"
        + "<button id='terms-agree'>Agree</button>"
      document.body.appendChild(dialog)
      document.querySelector("#terms-agree").onclick =
        () => { window.__termsClicked++ }
    })
    const error = await discoverDeepSeekModels(page)
      .then(() => null, (e) => e)
    assert.match(error?.message ?? "", /BROWSER_TERMS_REQUIRED/)
    assert.equal(error?.notDispatched, true)
    assert.equal(await page.evaluate(() => window.__termsClicked), 0)
    assert.equal(await page.evaluate(() => window.__dispatches), 0)
  } finally { await page.close() }
})

test("email-only sign-in wall is login-required, not layout drift", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  try {
    await page.route("https://chat.deepseek.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: `<!doctype html>
        <body><h1>Log in</h1>
        <input type="email" placeholder="Email address">
        <button>Log in</button></body>` }))
    await page.goto("https://chat.deepseek.com/sign_in")
    const error = await discoverDeepSeekModels(page)
      .then(() => null, (e) => e)
    assert.match(error?.message ?? "", /BROWSER_LOGIN_REQUIRED/)
    assert.equal(error?.notDispatched, true)
  } finally { await page.close() }
})
