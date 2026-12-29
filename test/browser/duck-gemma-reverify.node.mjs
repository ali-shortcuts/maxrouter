// Reverify lane A (2026-12-21): Duck 418 with a parked Stop must fail
// precise and fast (never burn the bound), partial text beside a
// refusal/quota gate must never false-complete, a burst pause must
// not false-final, quota beside a parked Stop must fail fast, and
// Gemma's 23-row picker (13 clickable Upgrade badges) must advertise
// only the 10 selectable enabled rows with honest counts. LOCAL
// fixtures only: no live dispatch, no external network, no resend.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { sendChat, discoverModels, chatRefusalTerminal } from "../../src/browser/ui.mjs"

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MAXROUTER_TEST_CHROMIUM ? { executablePath: process.env.MAXROUTER_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"]
  })
})
after(async () => { await browser?.close() })

test("reverify unit: refusal terminal ignores parked Stop, single idle 418 ends after silence", () => {
  const now = 100_000
  const base = { requests: 3, posts: 3, refusals: 3, failed: 0, ok: 0,
    lastRefusalAt: now - 3000, lastRequestAt: now - 3000 }
  // Parked/visible Stop (busy) must not veto repeated-refusal terminal.
  assert.equal(chatRefusalTerminal(base, { busy: true, now }), true)
  // Partial element landed: still terminal, never a false final.
  assert.equal(chatRefusalTerminal(base,
    { busy: false, answerCount: 1, expectedAnswers: 0, now }), true)
  // Single 418, generation idle, long silence, nothing in flight.
  assert.equal(chatRefusalTerminal(
    { requests: 1, posts: 1, refusals: 1, failed: 0, ok: 0,
      lastRefusalAt: now - 7000, lastRequestAt: now - 7000 },
    { busy: false, now }), true)
  // Single 418 while busy may still token-refresh recover: wait.
  assert.equal(chatRefusalTerminal(
    { requests: 1, posts: 1, refusals: 1, failed: 0, ok: 0,
      lastRefusalAt: now - 7000, lastRequestAt: now - 7000 },
    { busy: true, now }), false)
  // A later success cancels refusal terminal (recovery completes).
  assert.equal(chatRefusalTerminal({ ...base, ok: 1 }, { busy: false, now }), false)
  // Retry still in flight: never declare refusal over it.
  assert.equal(chatRefusalTerminal({ ...base, requests: 4 },
    { busy: false, now }), false)
})

// ---- Duck fixtures ----
const duck = siteById("duckai")
const duckSelectors = selectorMap(duck)
function duckHtml(mode) {
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button type="button">New Chat</button>
  <section id="answers"></section>
  <form method="post">
    <textarea name="user-prompt" placeholder="Ask anything privately"></textarea>
    <button type="button" data-testid="duckai-reasoning-button" aria-label="Reasoning mode">Fast</button>
    <button type="button" data-testid="model-picker-button" aria-expanded="false">6 Luna</button>
    <button type="submit" aria-label="Submit" disabled>Ask</button>
  </form>
  <button aria-label="Stop generating" hidden>Stop</button>
  <script>
  window.__sent = 0;
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const submit = document.querySelector('button[aria-label="Submit"]');
  const stop = document.querySelector('button[aria-label="Stop generating"]');
  prompt.addEventListener('input', () => { submit.disabled = !prompt.value.trim(); });
  const answer = (text) => {
    const turn = document.createElement('div');
    turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
      '<div><div class="space-y-4 whitespace-normal"><p></p></div></div>';
    turn.querySelector('p').textContent = text;
    document.getElementById('answers').append(turn);
    return turn.querySelector('p');
  };
  document.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault(); window.__sent++;
    prompt.value = ''; submit.disabled = true;
    stop.hidden = false;
    const mode = ${JSON.stringify(mode)};
    const post = () => fetch('/duckchat/v1/chat', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    if (mode === 'single418-parked') {
      await post();
      stop.style.opacity = '0'; // parked Stop: idle, not generation
      return;
    }
    if (mode === 'single418-busy') {
      await post();
      return; // Stop stays visible/active, no answer ever lands
    }
    if (mode === 'partial-refusal') {
      answer('par');
      for (let i = 0; i < 3; i++) await post();
      stop.hidden = true;
      return;
    }
    if (mode === 'burst-pause') {
      await post();
      const p = answer('par');
      stop.hidden = true; // burst pause: Stop detaches between chunks
      setTimeout(() => { p.textContent = 'partial final answer'; }, 1800);
      return;
    }
  });
  </script>`
}
async function duckFixture(mode) {
  const context = await browser.newContext()
  let posts = 0
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url())
    if (route.request().url() === duck.url)
      return route.fulfill({ contentType: "text/html", body: duckHtml(mode) })
    if (url.pathname === "/duckchat/v1/chat" && route.request().method() === "POST") {
      posts++
      return route.fulfill({
        status: mode === "burst-pause" ? 200 : 418,
        contentType: "text/plain", body: "x" })
    }
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(duck.url)
  return { context, page, posts: () => posts }
}

test("reverify duck: single 418 + parked Stop fails precise fast, one dispatch", async () => {
  const { context, page, posts } = await duckFixture("single418-parked")
  try {
    const started = Date.now()
    const error = await sendChat(page, duck, duckSelectors,
      { prompt: "hi", timeoutMs: 20_000 }).then(() => null, (e) => e)
    assert.match(error.message, /^BROWSER_SITE_ERROR/)
    assert.match(error.message, /418/)
    assert.equal(error.httpStatus, 418)
    assert.equal(error.diagnosis, "site-http-refusal")
    assert.ok(Date.now() - started < 14_000,
      `precise fast, not the bound (${Date.now() - started}ms)`)
    assert.equal(await page.evaluate(() => window.__sent), 1)
    assert.equal(posts(), 1, "never resent")
  } finally { await context.close() }
})

test("reverify duck: single 418 + busy Stop + no answer fails precise after recovery window, one dispatch", async () => {
  const { context, page, posts } = await duckFixture("single418-busy")
  try {
    const started = Date.now()
    const error = await sendChat(page, duck, duckSelectors,
      { prompt: "hi", timeoutMs: 60_000 }).then(() => null, (e) => e)
    const elapsed = Date.now() - started
    assert.match(error.message, /^BROWSER_SITE_ERROR/)
    assert.match(error.message, /418/)
    assert.equal(error.httpStatus, 418)
    assert.equal(error.diagnosis, "site-http-refusal")
    // Recovery window honoured (not instant), bound not burned.
    assert.ok(elapsed >= 19_000, `recovery window (${elapsed}ms)`)
    assert.ok(elapsed < 40_000, `precise fast, not the bound (${elapsed}ms)`)
    assert.equal(await page.evaluate(() => window.__sent), 1)
    assert.equal(posts(), 1, "never resent")
  } finally { await context.close() }
})

test("reverify duck: partial text + repeated 418 never false-completes", async () => {
  const { context, page, posts } = await duckFixture("partial-refusal")
  try {
    const started = Date.now()
    const error = await sendChat(page, duck, duckSelectors,
      { prompt: "hi", timeoutMs: 20_000 }).then(() => null, (e) => e)
    assert.match(error.message, /^BROWSER_SITE_ERROR/)
    assert.match(error.message, /418/)
    assert.ok(Date.now() - started < 14_000)
    assert.equal(await page.evaluate(() => window.__sent), 1)
    assert.equal(posts(), 3)
  } finally { await context.close() }
})

test("reverify duck: burst pause does not false-final the partial chunk", async () => {
  const { context, page } = await duckFixture("burst-pause")
  try {
    const text = await sendChat(page, duck, duckSelectors,
      { prompt: "hi", timeoutMs: 20_000 })
    assert.equal(text, "partial final answer")
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})

// ---- Gemma fixtures ----
const gemma = siteById("gemma")
function gemmaHtml(mode) {
  return `<!doctype html><meta charset="utf-8"><title>Gemma AI</title>
  <style>button{width:170px;height:36px}textarea{width:500px;height:60px}</style>
  <aside><button aria-label="Start a new chat from the sidebar">New chat</button></aside>
  <main style="margin-top:200px"><section id="answers"></section>
  <div id="banner-slot"></div>
  <div id="composer">
    <textarea aria-label="Ask Gemma AI" placeholder="Ask Gemma AI"></textarea>
    <button aria-haspopup="menu" aria-expanded="false">Free Model 1</button>
    <button aria-label="Send message" disabled>Send</button>
  </div>
  <button aria-label="Stop generating" hidden>Stop</button></main>
  <script>
  window.__sent = 0;
  const ta = document.querySelector('#composer textarea');
  const send = document.querySelector('[aria-label="Send message"]');
  const stop = document.querySelector('[aria-label^="Stop"]');
  const sync = () => { send.disabled = !ta.value.trim(); };
  ta.addEventListener('input', sync); setInterval(sync, 50);
  send.onclick = () => {
    if (send.disabled) return;
    window.__sent++; ta.value = ''; sync();
    stop.hidden = false; // parked Stop stays visible beside the gate
    const mode = ${JSON.stringify(mode)};
    if (mode === 'quota-partial') {
      const a = document.createElement('div');
      a.className = 'chat-markdown bg-transparent text-foreground';
      a.textContent = 'par';
      document.getElementById('answers').append(a);
    }
    const banner = document.createElement('div');
    banner.style.width = '560px';
    banner.innerHTML = 'Guest quota exceeded. Please sign in to continue.' +
      '<button>Continue with Google</button>';
    document.getElementById('banner-slot').append(banner);
  };
  </script>`
}
async function gemmaFixture(mode) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await context.route("**/*", (route) =>
    route.request().url() === gemma.url
      ? route.fulfill({ contentType: "text/html", body: gemmaHtml(mode) })
      : route.abort())
  const page = await context.newPage()
  await page.goto(gemma.url)
  return { context, page }
}

test("reverify gemma: quota gate + parked Stop fails fast precise", async () => {
  const { context, page } = await gemmaFixture("quota-parked")
  try {
    const started = Date.now()
    const error = await sendChat(page, gemma, gemma.selectors,
      { prompt: "hi", timeoutMs: 20_000 }).then(() => null, (e) => e)
    assert.match(error.message, /guest quota/)
    assert.equal(error.quotaGate, "guest")
    assert.ok(Date.now() - started < 10_000,
      `fast quota failure (${Date.now() - started}ms)`)
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})

test("reverify gemma: partial text + quota gate + parked Stop never false-completes", async () => {
  const { context, page } = await gemmaFixture("quota-partial")
  try {
    const started = Date.now()
    const error = await sendChat(page, gemma, gemma.selectors,
      { prompt: "hi", timeoutMs: 20_000 }).then(() => null, (e) => e)
    assert.match(error.message, /guest quota/)
    assert.equal(error.quotaGate, "guest")
    assert.ok(Date.now() - started < 10_000)
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})

test("reverify gemma: 23 raw rows, 13 Upgrade-locked, only 10 selectable advertised", async () => {
  const free = Array.from({ length: 10 }, (_, i) => `Free Model ${i + 1}`)
  const paid = Array.from({ length: 13 }, (_, i) => `Paid Model ${i + 1}`)
  const rows = [
    ...free.map((m) => `<div role="menuitem"><span>${m}</span></div>`),
    // Clickable Upgrade badge with an icon: badge text plus an svg
    // descendant, nested inside the menuitem row.
    ...paid.map((m) => `<div role="menuitem"><span>${m}</span>` +
      `<button type="button" class="upgrade-badge">` +
      `<svg width="10" height="10"><path d="M0 0h10v10z"/></svg>UPGRADE</button></div>`)
  ].join("")
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  await context.route("**/*", (route) =>
    route.request().url() === gemma.url
      ? route.fulfill({ contentType: "text/html", body: `<!doctype html>
  <meta charset="utf-8"><style>button{width:170px;height:36px}textarea{width:500px;height:60px}
  [role="menuitem"]{width:320px;height:36px}</style>
  <aside><button aria-label="Start a new chat from the sidebar">New chat</button></aside>
  <main><section id="answers"></section>
  <div id="composer"><textarea aria-label="Ask Gemma AI"></textarea>
  <button id="trigger" aria-haspopup="menu" aria-expanded="false">Free Model 1</button>
  <button aria-label="Send message" disabled>Send</button></div>
  <div id="menu" hidden>${rows}</div>
  <button aria-label="Stop generating" hidden>Stop</button></main>
  <script>
  const trigger = document.getElementById('trigger'), menu = document.getElementById('menu');
  trigger.onclick = () => { menu.hidden = !menu.hidden;
    trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') {
    menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } });
  </script>` })
      : route.abort())
  const page = await context.newPage()
  await page.goto(gemma.url)
  try {
    const models = await discoverModels(page, gemma, gemma.selectors)
    assert.deepEqual([...models.values()].map((m) => m.name), free,
      "advertised = selectable enabled only, Upgrade rows excluded")
    const counts = models.catalogue.counts
    assert.equal(counts.raw, 23)
    assert.equal(counts.upgrade, 13)
    assert.equal(counts.selectable, 10)
    assert.equal(counts.advertised, 10)
  } finally { await context.close() }
})
