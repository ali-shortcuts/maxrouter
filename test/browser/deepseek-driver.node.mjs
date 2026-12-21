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

const HTML = `<!doctype html><html><head><style>
  body{font-family:sans-serif;margin:0;display:flex}
  #sidebar{width:200px;border-right:1px solid #ddd;padding:12px}
  main{flex:1;padding:24px;position:relative;min-height:560px}
  #composer{position:absolute;left:60px;right:60px;bottom:40px;border:1px solid #ccc;border-radius:16px;padding:12px}
  textarea{width:100%;height:56px;border:0;outline:0;resize:none}
  .toggle{display:inline-block;cursor:pointer;border:1px solid rgb(209,213,219);
    color:rgb(55,65,81);border-radius:999px;padding:4px 12px;margin-right:8px}
  .toggle.on{color:rgb(37,99,235);background:rgba(37,99,235,.12);
    border-color:rgb(37,99,235)}
  .icon{width:36px;height:36px;border-radius:50%;border:0;background:rgb(147,197,253)}
  .row{display:flex;justify-content:space-between;align-items:center}
  .dots span{display:inline-block;width:8px;height:8px;border-radius:50%;
    background:#999;animation:pulse 1s infinite}
  @keyframes pulse{50%{opacity:.2}}
  .spin{animation:pulse 1s infinite}
</style></head><body>
  <div id="sidebar">
    <button aria-label="Search Ctrl K"></button>
    <div id="newchat" style="cursor:pointer" aria-label="New chat ⌘ J">New chat</div>
    <div>Today</div><a href="#">Old chat</a><button></button>
  </div>
  <main>
    <h1 id="heading">Hello, let's start chatting</h1>
    <div id="messages"></div>
    <div id="gate"></div>
    <div id="composer">
      <textarea placeholder="Message DeepSeek"></textarea>
      <div class="row">
        <div>
          <span class="toggle" id="deepthink">DeepThink</span>
          <span class="toggle on" id="search">Search</span>
        </div>
        <div>
          <button class="icon" id="attach"></button>
          <button class="icon" id="send"></button>
        </div>
      </div>
    </div>
    <p>AI-generated, for reference only.</p>
  </main>
<script>
  window.__dispatches = 0
  const messages = document.querySelector("#messages")
  const area = document.querySelector("textarea")
  for (const id of ["deepthink", "search"])
    document.querySelector("#" + id).addEventListener("click", (event) =>
      event.currentTarget.classList.toggle("on"))
  document.querySelector("#newchat").addEventListener("click", () => {
    messages.innerHTML = ""; area.value = ""
    document.querySelector("#heading").style.display = ""
  })
  document.querySelector("#send").addEventListener("click", () => {
    const prompt = area.value.trim()
    if (!prompt) return
    window.__dispatches++
    area.value = ""
    document.querySelector("#heading").style.display = "none"
    const user = document.createElement("div")
    user.textContent = prompt
    const dots = document.createElement("div")
    dots.className = "dots"
    dots.innerHTML = "<span></span><span></span><span></span>"
    messages.append(user, dots)
    const send = document.querySelector("#send")
    send.classList.add("spin")
    setTimeout(() => {
      dots.remove(); send.classList.remove("spin")
      if (window.__gate) {
        document.querySelector("#gate").innerHTML =
          '<div role="alert">' + window.__gate + "</div>"
        return
      }
      const reply = prompt.includes("FOLLOWUP")
        ? "MAXROUTER-DEEPSEEK-FOLLOWUP" : "MAXROUTER-DEEPSEEK-OK"
      const turn = document.createElement("div")
      turn.innerHTML = "<div>" + reply + "</div><div>" + reply + "</div>"
        + "<div><button></button><button>Read aloud</button>"
        + "<button>Usage cost</button></div>"
      messages.append(turn)
    }, window.__delay ?? 250)
  })
</script></body></html>`

let browser
before(async () => {
  browser = await chromium.launch({ headless: true,
    executablePath: process.env.MULTIVERSE_TEST_CHROMIUM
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

test("ambiguous toggle styling and extra unnamed button fail closed, zero dispatch", async () => {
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
      timeoutMs: 2_500 }), /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(await page.evaluate(() => window.__dispatches), 1)
  } finally { await page.close() }
})
