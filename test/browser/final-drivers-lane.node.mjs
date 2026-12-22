// Final drivers lane fixture proofs (local Chromium only, no live
// site traffic): Arena quota/Generating scoping and first-line model
// label stripping; DeepSeek answer dedupe preserving legitimate
// repeated lines while collapsing a duplicated message body.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { arenaFixtureHtml } from "../fixtures/arena-signed-in-fixture.mjs"
import { createArenaCandidateDriver }
  from "../../src/browser/arena-driver.mjs"
import { observeDeepSeekSurface }
  from "../../src/browser/deepseek-driver.mjs"

let browser
before(async () => {
  browser = await chromium.launch({ headless: true,
    ...(process.env.MULTIVERSE_TEST_CHROMIUM
      ? { executablePath: process.env.MULTIVERSE_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"] })
})
after(async () => { await browser?.close().catch(() => {}) })

async function arenaPage() {
  const context = await browser.newContext()
  await context.route("https://arena.ai/**", (route) =>
    route.fulfill({ contentType: "text/html", body: arenaFixtureHtml() }))
  const page = await context.newPage()
  await page.goto("https://arena.ai/text")
  return { context, page }
}
// Inject one assistant message mirroring the fixture shape: optional
// label element, body HTML, Like/Dislike/Copy trio.
const injectArenaAnswer = (page, bodyHtml) => page.evaluate((html) => {
  const d = document.createElement("div")
  d.className = "msg assistant"
  d.innerHTML = html
  for (const name of ["Like", "Dislike", "Copy"]) {
    const b = document.createElement("button")
    b.textContent = name
    d.appendChild(b)
  }
  document.getElementById("messages").prepend(d)
}, bodyHtml)

test("arena: quoted quota/Generating text in an answer is not a gate or busy", async () => {
  const { context, page } = await arenaPage()
  try {
    await injectArenaAnswer(page,
      "<div>claude-fixture-1</div>"
      + "<p>Generating...</p>"
      + "<p>Your usage limit and quota are discussed here. "
      + "Upgrade or sign in for more.</p>")
    const driver = createArenaCandidateDriver()
    const snap = await driver.snapshot(page)
    assert.equal(snap.quotaGate, null)
    assert.equal(snap.generatingText, false)
    assert.equal(snap.answers.length, 1)
    assert.equal(snap.answers[0].modelLabel, "claude-fixture-1")
    assert.match(snap.answers[0].text, /^Generating\.\.\./)
    assert.match(snap.answers[0].text, /usage limit/)
  } finally { await context.close() }
})

test("arena: real alert quota and Generating+Stop cluster still detected", async () => {
  const { context, page } = await arenaPage()
  try {
    await page.evaluate(() => {
      document.getElementById("quotaBox").hidden = false
      document.getElementById("generating").hidden = false
    })
    const snap = await createArenaCandidateDriver().snapshot(page)
    assert.equal(snap.quotaGate, "limit")
    assert.equal(snap.generatingText, true)
    assert.equal(snap.stop.enabled, true)
  } finally { await context.close() }
})

test("arena: legit first lines are never stripped as a model label", async () => {
  const { context, page } = await arenaPage()
  try {
    const driver = createArenaCandidateDriver()
    await injectArenaAnswer(page,
      "<div><p>Hello world</p><p>Body text here.</p></div>")
    let snap = await driver.snapshot(page)
    assert.equal(snap.answers[0].modelLabel, null)
    assert.equal(snap.answers[0].text, "Hello world\nBody text here.")
    await page.evaluate(() =>
      document.getElementById("messages").innerHTML = "")
    await injectArenaAnswer(page,
      "<div><h2>Summary</h2><p>Body text here.</p></div>")
    snap = await driver.snapshot(page)
    assert.equal(snap.answers[0].modelLabel, null)
    assert.equal(snap.answers[0].text, "Summary\nBody text here.")
  } finally { await context.close() }
})

test("arena: only a proven separate label element is stripped", async () => {
  const { context, page } = await arenaPage()
  try {
    const driver = createArenaCandidateDriver()
    // Known router label as its own element before the body.
    await injectArenaAnswer(page,
      "<div>Max Router</div><p>Routed answer.</p>")
    let snap = await driver.snapshot(page)
    assert.equal(snap.answers[0].modelLabel, "Max Router")
    assert.equal(snap.answers[0].text, "Routed answer.")
    await page.evaluate(() =>
      document.getElementById("messages").innerHTML = "")
    // A pretty name is proven only when it is the bound context label.
    await injectArenaAnswer(page,
      "<div>Gemini Pro</div><p>Pretty answer.</p>")
    snap = await driver.snapshot(page)
    assert.equal(snap.answers[0].modelLabel, null)
    assert.match(snap.answers[0].text, /^Gemini Pro/)
    driver.bindContext({ section: "text", modelLabel: "Gemini Pro",
      freshStart: false })
    snap = await driver.snapshot(page)
    assert.equal(snap.answers[0].modelLabel, "Gemini Pro")
    assert.equal(snap.answers[0].text, "Pretty answer.")
  } finally { await context.close() }
})

// ---- DeepSeek dedupe ----
const DEEPSEEK_HTML = `<!doctype html><html><head><style>
  body{font-family:sans-serif;margin:0;display:flex}
  #sidebar{width:200px;padding:12px}
  main{flex:1;padding:24px;position:relative;min-height:560px}
  #composer{position:absolute;left:60px;right:60px;bottom:40px;
    border:1px solid #ccc;border-radius:16px;padding:12px}
  textarea{width:100%;height:56px;border:0;outline:0;resize:none}
  .toggle{display:inline-block;cursor:pointer;
    border:1px solid rgb(209,213,219);color:rgb(55,65,81);
    border-radius:999px;padding:4px 12px;margin-right:8px}
  .toggle.on{color:rgb(37,99,235);background:rgba(37,99,235,.12);
    border-color:rgb(37,99,235)}
  .icon{width:36px;height:36px;border-radius:50%;border:0}
  .row{display:flex;justify-content:space-between;align-items:center}
</style></head><body>
  <div id="sidebar"><div style="cursor:pointer">New chat</div></div>
  <main>
    <div id="messages"></div>
    <div id="composer">
      <textarea placeholder="Message DeepSeek"></textarea>
      <div class="row">
        <div><span class="toggle">DeepThink</span>
        <span class="toggle on">Search</span></div>
        <div><button class="icon"></button>
        <button class="icon"></button></div>
      </div>
    </div>
  </main>
<script>
  window.__addAnswer = (html) => {
    const turn = document.createElement("div")
    turn.innerHTML = html
      + "<div><button>Read aloud</button>"
      + "<button>Usage cost</button></div>"
    document.querySelector("#messages").append(turn)
  }
  window.__clear = () =>
    document.querySelector("#messages").innerHTML = ""
</script></body></html>`

async function deepSeekPage() {
  const context = await browser.newContext(
    { viewport: { width: 1280, height: 800 } })
  await context.route("https://chat.deepseek.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: DEEPSEEK_HTML }))
  const page = await context.newPage()
  await page.goto("https://chat.deepseek.com/")
  return { context, page }
}
const deepSeekAnswer = async (page, html) => {
  await page.evaluate((h) => { window.__clear(); window.__addAnswer(h) },
    html)
  const scan = await observeDeepSeekSurface(page)
  assert.equal(scan.doneCount, 1, JSON.stringify(scan.answers))
  return scan.answers[0]
}

test("deepseek: legitimate repeated lines survive extraction", async () => {
  const { context, page } = await deepSeekPage()
  try {
    assert.equal(await deepSeekAnswer(page,
      "<pre>Ha\nHa\nHa</pre>"), "Ha\nHa\nHa")
    assert.equal(await deepSeekAnswer(page,
      "<pre>Yes\nNo\nYes\nNo</pre>"), "Yes\nNo\nYes\nNo")
    assert.equal(await deepSeekAnswer(page,
      "<div><p>Ha</p><p>Ha</p></div>"), "Ha\nHa")
    assert.equal(await deepSeekAnswer(page,
      "<div>OKOK</div>"), "OKOK")
  } finally { await context.close() }
})

test("deepseek: duplicated message body still collapses to one answer", async () => {
  const { context, page } = await deepSeekPage()
  try {
    assert.equal(await deepSeekAnswer(page,
      "<div>Line one<br>Line two</div>"
      + "<div>Line one<br>Line two</div>"), "Line one\nLine two")
    assert.equal(await deepSeekAnswer(page,
      "<div>MAXROUTER-DEEPSEEK-OK</div>"
      + "<div>MAXROUTER-DEEPSEEK-OK</div>"), "MAXROUTER-DEEPSEEK-OK")
  } finally { await context.close() }
})
