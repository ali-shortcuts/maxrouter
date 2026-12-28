// Chromium fixture regressions for the DeepSeek existing-browser
// adapter: exact mode identity, exactly attachment+send, discovery
// surface proof, quota guard, structural answer dedupe. Fixture
// evidence only; no real site or live claim.
import { chromium } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8");
const browser = await chromium.launch();
const STUB = `<script>
  window.__listener = null;
  window.chrome = { runtime: { onMessage: { addListener: (fn) => { window.__listener = fn; } } } };
  window.__op = (msg) => new Promise((resolve) => {
    if (!window.__listener(msg, {}, resolve))
      resolve({ ok: false, error: "NO_ASYNC" });
  });
</script>`;
async function pageFor(html) {
  const page = await browser.newPage();
  await page.route("https://chat.deepseek.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: STUB + html }));
  await page.goto("https://chat.deepseek.com/");
  await page.addScriptTag({ content: contentJs });
  return page;
}
const op = (page, msg) => page.evaluate((m) => window.__op(m), msg);
function fixture({ unnamed = 2, extra = "", answerBody = "'Ans'" } = {}) {
  return `<body><div id="answers"></div>${extra}
  <div style="position:relative;width:700px;margin:200px auto">
    <textarea placeholder="Message DeepSeek" style="width:680px;height:60px"></textarea>
    <div>
      <button id="deepThink" style="color:rgb(30,30,30);background:rgb(240,240,240)">DeepThink</button>
      <button id="search" style="color:rgb(20,90,220);background:rgb(220,235,255)">Search</button>
      ${unnamed >= 1 ? '<button id="attach" style="width:32px;height:32px;margin-left:420px"></button>' : ""}
      ${unnamed >= 2 ? '<button id="send" style="width:32px;height:32px"></button>' : ""}
    </div>
  </div>
  <script>
    window.__clicks = { attach: 0, send: 0 };
    const blue = 'color:rgb(20,90,220);background:rgb(220,235,255)';
    const neutral = 'color:rgb(30,30,30);background:rgb(240,240,240)';
    for (const id of ['deepThink', 'search']) {
      const el = document.getElementById(id);
      el.onclick = () => { el.style.cssText =
        el.style.color.includes('220') ? neutral : blue; };
    }
    const ta = document.querySelector('textarea');
    const answer = () => {
      const prompt = ta.value; if (!prompt) return; ta.value = '';
      const bubble = document.createElement('div');
      bubble.textContent = prompt;
      document.getElementById('answers').appendChild(bubble);
      setTimeout(() => {
        const wrap = document.createElement('div');
        wrap.innerHTML = '<div>' + (${answerBody}) + '</div>'
          + '<button>Read aloud</button><button>Usage cost 0</button>';
        document.getElementById('answers').appendChild(wrap);
      }, 300);
    };
    if (document.getElementById('attach'))
      document.getElementById('attach').onclick =
        () => { window.__clicks.attach++; answer(); };
    if (document.getElementById('send'))
      document.getElementById('send').onclick =
        () => { window.__clicks.send++; answer(); };
  </script></body>`;
}
const model = { label: "DeepSeek Chat (Search on)",
  value: "deepseek-chat:search-on+deepthink-off" };

test("deepseek extension adapter fails closed on drift", async () => {
  try {
    // Label/value naming different modes never dispatches.
    let page = await pageFor(fixture());
    let res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek",
      model: { label: model.label,
        value: "deepseek-chat:search-off+deepthink-off" },
      prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "BROWSER_MODEL_UNAVAILABLE");
    assert.equal(res.dispatched, false);
    assert.deepEqual(await page.evaluate(() => window.__clicks),
      { attach: 0, send: 0 });
    await page.close();

    // One unnamed button: discovery lists nothing, chat clicks nothing.
    page = await pageFor(fixture({ unnamed: 1 }));
    res = await op(page, { type: "maxrouter-op", op: "discover-models",
      siteId: "deepseek", timeoutMs: 5000 });
    assert.equal(res.ok, false);
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek", model, prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false);
    assert.equal(res.dispatched, false);
    assert.deepEqual(await page.evaluate(() => window.__clicks),
      { attach: 0, send: 0 });
    await page.close();

    // Ambiguous answer shape blocks discovery.
    page = await pageFor(fixture({
      extra: "<div><p>old</p><button>Read aloud</button></div>" }));
    res = await op(page, { type: "maxrouter-op", op: "discover-models",
      siteId: "deepseek", timeoutMs: 5000 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "BROWSER_AMBIGUOUS_RESPONSE");
    await page.close();

    // Quota banner is a precise pre-dispatch rate-limit stop.
    page = await pageFor(fixture({
      extra: '<div role="alert">Daily usage limit reached.</div>' }));
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek", model, prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "BROWSER_RATE_LIMITED");
    assert.equal(res.dispatched, false);
    assert.deepEqual(await page.evaluate(() => window.__clicks),
      { attach: 0, send: 0 });
    await page.close();

    // D4: a user draft stops the turn before any toggle click:
    // mode selection must never mutate toggles for a turn that
    // then refuses on the non-empty composer.
    page = await pageFor(fixture());
    await page.evaluate(() => {
      document.querySelector("textarea").value = "my own draft";
    });
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek",
      model: { label: "DeepSeek Chat (DeepThink)",
        value: "deepseek-chat:search-off+deepthink-on" },
      prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "BROWSER_CHAT_NOT_EMPTY");
    assert.equal(res.dispatched, false);
    assert.deepEqual(await page.evaluate(() => ({
      deepThink: document.getElementById("deepThink").style.color,
      search: document.getElementById("search").style.color,
      draft: document.querySelector("textarea").value,
      clicks: window.__clicks
    })), { deepThink: "rgb(30, 30, 30)", search: "rgb(20, 90, 220)",
      draft: "my own draft", clicks: { attach: 0, send: 0 } });
    await page.close();

    // D4: toggle state is re-verified after fill. A mode flip
    // during fill (site/user) fails closed pre-dispatch and our
    // own draft is removed; the turn is never sent under a mode
    // identity the page no longer proves.
    page = await pageFor(fixture());
    await page.evaluate(() => {
      const ta = document.querySelector("textarea");
      ta.addEventListener("input", () => {
        if (ta.value === "hi")
          document.getElementById("search").style.cssText =
            "color:rgb(30,30,30);background:rgb(240,240,240)";
      });
    });
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek", model, prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "BROWSER_LAYOUT_CHANGED");
    assert.equal(res.dispatched, false);
    assert.deepEqual(await page.evaluate(() => window.__clicks),
      { attach: 0, send: 0 });
    assert.equal(await page.evaluate(
      () => document.querySelector("textarea").value), "");
    await page.close();

    // Legitimate repeated lines survive verbatim.
    page = await pageFor(fixture({ answerBody: "'Ha<br>Ha<br>OKOK'" }));
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek", model, prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.text, "Ha\nHa\nOKOK");
    await page.close();
  } finally { await browser.close(); }
});
