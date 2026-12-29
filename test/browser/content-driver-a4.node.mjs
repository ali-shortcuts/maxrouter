// Chromium fixtures for driver-mediums lane A4 (content script):
// M9 guard cost, M10 foreign menu, M11 draft race / prompt exposure,
// picker scroll completeness, closePicker human-gate safety.
// Fixture evidence only: no real site, sign-in, or live claim.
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
    const keep = window.__listener(msg, {}, resolve);
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" });
  });
</script>`;
async function pageFor(origin, html) {
  const page = await browser.newPage();
  await page.route(origin + "/**", (route) =>
    route.fulfill({ contentType: "text/html", body: STUB + html }));
  await page.goto(origin + "/");
  await page.addScriptTag({ content: contentJs });
  return page;
}
const op = (page, msg) => page.evaluate((m) => window.__op(m), msg);
let failures = 0;
function check(name, cond, extra = "") {
  if (!cond) console.log("FAIL", name, extra);
  if (!cond) failures++;
  else console.log("ok", name, extra);
}

test("A4 content: foreign menu, draft race, scroll, gate, guard cost", async () => {
try {
// ---------- M10: Gemma foreign menu is not the catalogue ----------
{
  const page = await pageFor("https://gemmaai.online", `
  <body>
    <div id="accountMenu">
      <div role="menuitem">Account settings</div>
      <div role="menuitem">Billing</div>
    </div>
    <form method="post">
      <button type="button" aria-haspopup="menu">Gemma 4 26B</button>
      <div id="menu" style="display:none">
        <div role="menuitem">Gemma 4 26B</div>
        <div role="menuitem">Llama Free</div>
      </div>
      <textarea placeholder="Ask Gemma AI"></textarea>
      <button type="submit" aria-label="Send message">Send</button>
    </form>
    <script>
      const menu = document.getElementById('menu');
      const account = document.getElementById('accountMenu');
      const trigger = document.querySelector('button[aria-haspopup=menu]');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { account.style.display = 'none';
          menu.style.display = 'none'; } });
      trigger.onclick = () => { menu.style.display = 'block'; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "gemma", timeoutMs: 10000 });
  check("M10 foreign menu not catalogue", res.ok
    && res.models.map((m) => m.label).join("|") === "Gemma 4 26B|Llama Free",
    JSON.stringify(res));
  await page.close();
}

// ---------- M11a: transformed prompt is removed on fill failure ----------
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">M</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea>
      <button type="button" aria-label="Send">Send</button></form>
    <script>
      window.__clicks = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        const flat = ta.value.replace(/\\n/g, ' ');
        if (flat !== ta.value) ta.value = flat;
      });
      document.querySelector('button[aria-label=Send]').onclick =
        () => { window.__clicks++; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
    siteId: "duckai", model: { label: "M", value: "m" },
    prompt: "line1\nline2", timeoutMs: 8000 });
  const state = await page.evaluate(() => ({
    value: document.querySelector('textarea').value,
    clicks: window.__clicks }));
  check("M11a prompt not left in composer after fill failure",
    !res.ok && res.dispatched === false && state.clicks === 0
      && state.value === "",
    JSON.stringify(res) + " " + JSON.stringify(state));
  await page.close();
}

// ---------- M11b: user draft typed during refill wait is preserved ----------
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">M</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea>
      <button type="button" aria-label="Send">Send</button></form>
    <script>
      window.__clicks = 0; window.__wiped = false;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        if (!window.__wiped && ta.value === 'secret prompt') {
          window.__wiped = true;
          ta.value = ''; // hydration wipe, synchronous
          setTimeout(() => { ta.value = 'user draft'; }, 300);
        }
      });
      document.querySelector('button[aria-label=Send]').onclick =
        () => { window.__clicks++; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
    siteId: "duckai", model: { label: "M", value: "m" },
    prompt: "secret prompt", timeoutMs: 10000 });
  const state = await page.evaluate(() => ({
    value: document.querySelector('textarea').value,
    clicks: window.__clicks }));
  check("M11b refill never overwrites user draft",
    !res.ok && res.error === "BROWSER_CHAT_NOT_EMPTY"
      && res.dispatched === false && state.clicks === 0
      && state.value === "user draft",
    JSON.stringify(res) + " " + JSON.stringify(state));
  await page.close();
}

// ---------- Picker scroll: virtualized Gemma catalogue is complete ----------
{
  const page = await pageFor("https://gemmaai.online", `
  <body>
    <form method="post">
      <button type="button" aria-haspopup="menu" aria-expanded="false">Model A</button>
      <div id="menu" style="display:none;height:60px;overflow-y:auto">
        <div style="height:300px;position:relative">
          <div id="rows" style="position:sticky;top:0"></div>
        </div>
      </div>
      <textarea placeholder="Ask Gemma AI"></textarea>
      <button type="submit" aria-label="Send message">Send</button>
    </form>
    <script>
      const names = ['Model A','Model B','Model C','Model D','Model E','Model F'];
      const menu = document.getElementById('menu');
      const rows = document.getElementById('rows');
      const render = () => {
        const start = Math.min(4, Math.floor(menu.scrollTop / 50));
        rows.innerHTML = names.slice(start, start + 2)
          .map((n) => '<div role="menuitem">' + n + '</div>').join('');
      };
      menu.addEventListener('scroll', render);
      const trigger = document.querySelector('button[aria-haspopup=menu]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); render(); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "gemma", timeoutMs: 10000 });
  check("picker scroll collects full virtualized catalogue", res.ok
    && res.models.map((m) => m.label).join("|")
      === "Model A|Model B|Model C|Model D|Model E|Model F",
    JSON.stringify(res));
  await page.close();
}

// ---------- Picker completeness: aria-setsize proves missing rows ----------
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">GPT-5 mini</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="a" aria-setsize="5" aria-posinset="1">Model A</button>
      <button role="menuitemradio" data-testid="b" aria-setsize="5" aria-posinset="2">Model B</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea></form>
    <script>
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "duckai", timeoutMs: 10000 });
  check("aria-setsize shortfall fails incomplete, not partial-as-complete",
    !res.ok && res.error === "BROWSER_CATALOGUE_INCOMPLETE"
      && res.dispatched === false, JSON.stringify(res));
  await page.close();
}

// ---------- closePicker must not dismiss a human gate ----------
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">Other</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="other" aria-checked="true">Other</button>
      <button role="menuitemradio" data-testid="target">Target</button>
    </div>
    <div id="terms" role="dialog" style="display:none">
      <p>Terms of service update</p><button>Agree</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea>
      <button type="button" aria-label="Send">Send</button></form>
    <script>
      window.__clicks = 0;
      const menu = document.getElementById('menu');
      const terms = document.getElementById('terms');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); };
      menu.querySelector('[data-testid=target]').onclick = () => {
        terms.style.display = 'block'; }; // menu stays open under gate
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          terms.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      document.querySelector('button[aria-label=Send]').onclick =
        () => { window.__clicks++; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
    siteId: "duckai", model: { label: "Target", value: "target" },
    prompt: "hi", timeoutMs: 8000 });
  const state = await page.evaluate(() => ({
    termsVisible: document.getElementById('terms').style.display !== 'none',
    clicks: window.__clicks }));
  check("closePicker leaves human gate standing",
    !res.ok && res.error === "BROWSER_TERMS_REQUIRED"
      && res.dispatched === false && state.clicks === 0
      && state.termsVisible === true,
    JSON.stringify(res) + " " + JSON.stringify(state));
  await page.close();
}

// ---------- closePicker: gate appearing after first Escape ----------
// The first Escape raises a Terms gate and leaves the menu open
// under it; a second Escape (or the trigger click) would dismiss
// the gate. closePicker must re-check the guard before every
// dismissal attempt and stop, leaving the gate standing.
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">Other</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="other" aria-checked="true">Other</button>
      <button role="menuitemradio" data-testid="target">Target</button>
    </div>
    <div id="terms" role="dialog" style="display:none">
      <p>Terms of service update</p><button>Agree</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea></form>
    <script>
      window.__escapes = 0;
      const menu = document.getElementById('menu');
      const terms = document.getElementById('terms');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { menu.style.display = 'block';
        trigger.setAttribute('aria-expanded', 'true'); };
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        window.__escapes++;
        if (window.__escapes === 1) { terms.style.display = 'block'; }
        else { menu.style.display = 'none';
          terms.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "duckai", timeoutMs: 10000 });
  const state = await page.evaluate(() => ({
    termsVisible: document.getElementById('terms').style.display !== 'none',
    escapes: window.__escapes }));
  check("closePicker stops when gate appears mid-close",
    res.ok && state.termsVisible === true && state.escapes === 1,
    JSON.stringify(res) + " " + JSON.stringify(state));
  await page.close();
}

// ---------- Arena discover: scroll bound is never partial-complete ----------
// A virtualized Arena picker still scrollable past the step bound
// must fail incomplete, exactly like Duck/Gemma pickerDiscover,
// instead of returning the partial window as the catalogue.
{
  const page = await pageFor("https://arena.ai", `
  <body>
    <button role="combobox" aria-label="Mode">Chat</button>
    <button aria-label="Modality: Text">Modality</button>
    <button aria-label="Model">Model</button>
    <div id="picker" style="display:none" role="dialog" aria-label="Mention a model">
      <input role="combobox" aria-label="Search models">
      <div id="scroller" style="height:60px;overflow-y:auto">
        <div style="height:60000px;position:relative">
          <div id="rows" style="position:sticky;top:0"></div>
        </div>
      </div>
    </div>
    <textarea aria-label="Ask anything"></textarea>
    <script>
      const picker = document.getElementById('picker');
      const scroller = document.getElementById('scroller');
      const rows = document.getElementById('rows');
      const render = () => {
        const start = Math.floor(scroller.scrollTop / 50);
        rows.innerHTML = [start, start + 1]
          .map((i) => '<div role="option">model-' + i + '</div>').join('');
      };
      scroller.addEventListener('scroll', render);
      document.querySelector('button[aria-label=Model]').onclick =
        () => { picker.style.display = 'block'; render(); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') picker.style.display = 'none'; });
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "arena", timeoutMs: 25000 });
  check("arena picker scroll exhaustion fails incomplete",
    !res.ok && res.error === "BROWSER_CATALOGUE_INCOMPLETE"
      && res.dispatched === false, JSON.stringify(res));
  await page.close();
}

// ---------- M9: Arena guard cost is not quadratic in answer count ----------
{
  const answers = Array.from({ length: 40 }, (_, i) =>
    `<div class="ans"><p>Answer ${i} with some quoted text.</p>`
    + `<div><button aria-label="Like">Like</button>`
    + `<button aria-label="Dislike">Dislike</button>`
    + `<button aria-label="Copy">Copy</button></div></div>`).join("");
  const page = await pageFor("https://arena.ai", `
  <body>
    <button role="combobox" aria-label="Mode">Chat</button>
    <button aria-label="Modality: Text">Modality</button>
    <button aria-label="Model">Model</button>
    <div id="picker" style="display:none" role="dialog" aria-label="Mention a model">
      <input role="combobox" aria-label="Search models">
      <div role="option" aria-selected="true">Max Router</div>
      <div role="option" aria-selected="false">claude-fixture-1</div>
    </div>
    <div id="answers">${answers}</div>
    <textarea aria-label="Ask anything"></textarea>
    <script>
      const picker = document.getElementById('picker');
      document.querySelector('button[aria-label=Model]').onclick =
        () => { picker.style.display = 'block'; };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') picker.style.display = 'none'; });
      window.__qsa = 0;
      const origDoc = Document.prototype.querySelectorAll;
      const origEl = Element.prototype.querySelectorAll;
      Document.prototype.querySelectorAll = function (...a) {
        window.__qsa++; return origDoc.apply(this, a); };
      Element.prototype.querySelectorAll = function (...a) {
        window.__qsa++; return origEl.apply(this, a); };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models",
    siteId: "arena", timeoutMs: 15000 });
  const qsa = await page.evaluate(() => window.__qsa);
  check("M9 arena discover querySelectorAll bounded (40 answers)",
    res.ok && res.models.length === 2 && qsa < 400,
    JSON.stringify(res) + " qsa=" + qsa);
  await page.close();
}

assert.equal(failures, 0);
} finally { await browser.close(); }
});
