// Chromium fixture for the final extension lane in
// extension/content.js: continuation must prove a NEW answer (count
// or text change), picker selection must verify checked/trigger
// (menu-closed alone proves nothing), and Duck locked/UPGRADE rows
// are excluded and unselectable. Fixture evidence only.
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
}

// Duck page: trigger label M (already selected), one baseline answer.
// `onSend` is JS run with (prompt, answersEl, slotEl) after the
// composer clears and Stop shows for 300 ms.
function duckPage({
  menuRows = `<button role="menuitemradio" data-testid="m" aria-checked="true">M</button>`,
  onRowClick = "", baseline = "OLD ANSWER", onSend = "" } = {}) {
  return `<body>
    <button data-testid="model-picker-button" aria-expanded="false">M</button>
    <div id="menu" style="display:none">${menuRows}</div>
    <div id="answers">${baseline
      ? `<div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>${baseline}</p></div></div></div>`
      : ""}</div>
    <form method="post"><textarea name="user-prompt"></textarea><span id="sendSlot"></span></form>
    <script>
      window.__sends = 0; window.__rowClicks = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      const setMenu = (open) => { menu.style.display = open ? 'block' : 'none';
        trigger.setAttribute('aria-expanded', String(open)); };
      trigger.onclick = () => setMenu(menu.style.display === 'none');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setMenu(false); });
      menu.querySelectorAll('button').forEach(b => b.onclick = () => {
        window.__rowClicks++; ${onRowClick} });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        document.getElementById('sendSlot').innerHTML =
          ta.value ? '<button type="button" aria-label="Ask">Ask</button>' : '';
        const send = document.querySelector('button[aria-label=Ask]');
        if (send) send.onclick = () => {
          window.__sends++;
          const prompt = ta.value; ta.value = '';
          const slot = document.getElementById('sendSlot');
          slot.innerHTML = '<button aria-label="Stop generating">Stop</button>';
          setTimeout(() => { slot.innerHTML = '';
            const answers = document.getElementById('answers');
            ${onSend} }, 300);
        };
      });
    </script>
  </body>`;
}
const duckChat = (page, model = { label: "M", value: "m" }, timeoutMs = 4000) =>
  op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model, prompt: "follow up", timeoutMs });

function gemmaPage({ onSend = "" } = {}) {
  return `<body>
    <div id="answers"><div class="chat-markdown bg-transparent text-foreground">OLD GEMMA</div></div>
    <form method="post">
      <button type="button" aria-haspopup="menu" aria-expanded="false">Gemma 4 26B</button>
      <div id="menu" style="display:none"><div role="menuitem" aria-checked="true">Gemma 4 26B</div></div>
      <textarea placeholder="Ask Gemma AI"></textarea>
      <button type="submit" aria-label="Send message" disabled>Send</button>
    </form>
    <script>
      window.__sends = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('button[aria-haspopup=menu]');
      const setMenu = (open) => { menu.style.display = open ? 'block' : 'none';
        trigger.setAttribute('aria-expanded', String(open)); };
      trigger.onclick = () => setMenu(menu.style.display === 'none');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setMenu(false); });
      menu.querySelectorAll('[role=menuitem]').forEach(item =>
        item.onclick = () => {
          menu.querySelectorAll('[role=menuitem]').forEach(x =>
            x.setAttribute('aria-checked', String(x === item)));
          trigger.textContent = item.textContent.trim();
          setMenu(false); });
      const ta = document.querySelector('textarea');
      const send = document.querySelector('button[aria-label="Send message"]');
      ta.addEventListener('input', () => { send.disabled = !ta.value; });
      send.onclick = (e) => { e.preventDefault(); window.__sends++;
        ta.value = ''; send.disabled = true;
        const stop = document.createElement('button');
        stop.setAttribute('aria-label', 'Stop generating'); stop.textContent = 'Stop';
        document.body.appendChild(stop);
        setTimeout(() => { stop.remove(); ${onSend} }, 300);
      };
    </script>
  </body>`;
}
const gemmaChat = (page, timeoutMs = 4000) =>
  op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
    model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
    prompt: "follow up", timeoutMs });

test("final-ext content: new-answer proof, picker verify, locked rows", async () => {
try {
  // (1a) Duck refusal/418 shape: busy flickers, composer clears, no
  // new answer element, old text unchanged -> never return old answer.
  {
    const page = await pageFor("https://duck.ai", duckPage());
    const res = await duckChat(page);
    check("duck refusal continuation not old answer",
      !res.ok && res.error === "BROWSER_TURN_UNCERTAIN"
      && res.dispatched === true, JSON.stringify(res));
    await page.close();
  }
  // (1b) Gemma same shape, single answer element, text unchanged.
  {
    const page = await pageFor("https://gemmaai.online", gemmaPage());
    const res = await gemmaChat(page);
    check("gemma refusal continuation not old answer",
      !res.ok && res.error === "BROWSER_TURN_UNCERTAIN"
      && res.dispatched === true, JSON.stringify(res));
    await page.close();
  }
  // (1c) Identical text in a NEW answer element is a proven new turn.
  {
    const page = await pageFor("https://duck.ai", duckPage({
      onSend: `answers.innerHTML += '<div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>OLD ANSWER</p></div></div></div>';`
    }));
    const res = await duckChat(page, { label: "M", value: "m" }, 10000);
    check("duck identical new-count answer accepted",
      res.ok && res.text === "OLD ANSWER", JSON.stringify(res));
    await page.close();
  }
  // (1d) Same-count element with changed text is a proven new turn.
  {
    const page = await pageFor("https://gemmaai.online", gemmaPage({
      onSend: `document.querySelector('.chat-markdown').textContent = 'NEW GEMMA';`
    }));
    const res = await gemmaChat(page, 10000);
    check("gemma same-count changed text accepted",
      res.ok && res.text === "NEW GEMMA", JSON.stringify(res));
    await page.close();
  }
  // (3a) Menu closes on row click but selection never lands (trigger
  // and checked unchanged): fail pre-dispatch, zero sends.
  {
    const rows = `
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="claude-haiku" aria-checked="false">Claude Haiku</button>`;
    const page = await pageFor("https://duck.ai", duckPage({
      menuRows: rows,
      onRowClick: `setMenu(false);`,
      onSend: `answers.innerHTML += '<div><h3 data-response-heading="active">x</h3><div><div class="space-y-4 whitespace-normal"><p>SHOULD NOT SEND</p></div></div></div>';`
    }));
    const res = await duckChat(page,
      { label: "Claude Haiku", value: "claude-haiku" }, 10000);
    const sends = await page.evaluate(() => window.__sends);
    check("picker menu-closed is not selected",
      !res.ok && res.error === "BROWSER_LAYOUT_CHANGED"
      && res.dispatched === false && sends === 0,
      JSON.stringify(res) + " sends=" + sends);
    await page.close();
  }
  // (3b) Checked lands but trigger label stays stale: verified via
  // checked state on reopen, chat proceeds.
  {
    const rows = `
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="claude-haiku" aria-checked="false">Claude Haiku</button>`;
    const page = await pageFor("https://duck.ai", duckPage({
      menuRows: rows,
      onRowClick: `menu.querySelectorAll('button').forEach(x =>
          x.setAttribute('aria-checked', String(x === b)));
        setMenu(false);`,
      onSend: `answers.innerHTML += '<div><h3 data-response-heading="active">x</h3><div><div class="space-y-4 whitespace-normal"><p>NEW DUCK</p></div></div></div>';`
    }));
    const res = await duckChat(page,
      { label: "Claude Haiku", value: "claude-haiku" }, 15000);
    check("picker checked-verified selection accepted",
      res.ok && res.text === "NEW DUCK", JSON.stringify(res));
    await page.close();
  }
  // (3b2) Trigger label lands as an exact line beside a chevron
  // line, checked never set: verified via trigger, chat proceeds.
  {
    const rows = `
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="claude-haiku" aria-checked="false">Claude Haiku</button>`;
    const page = await pageFor("https://duck.ai", duckPage({
      menuRows: rows,
      onRowClick: `menu.querySelectorAll('button').forEach(x =>
          x.setAttribute('aria-checked', 'false'));
        trigger.innerHTML = 'Claude Haiku<br>▾'; setMenu(false);`,
      onSend: `answers.innerHTML += '<div><h3 data-response-heading="active">x</h3><div><div class="space-y-4 whitespace-normal"><p>NEW DUCK 2</p></div></div></div>';`
    }));
    const res = await duckChat(page,
      { label: "Claude Haiku", value: "claude-haiku" }, 15000);
    check("picker trigger-line-verified selection accepted",
      res.ok && res.text === "NEW DUCK 2", JSON.stringify(res));
    await page.close();
  }
  // (3c) Duck UPGRADE row (enabled, badge leaf): excluded from
  // discovery and unselectable (never clicked, zero sends).
  {
    const rows = `
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="claude-pro">Claude Pro <span>UPGRADE</span></button>
      <button role="menuitemradio" data-testid="llama-free">Llama Free</button>`;
    const page = await pageFor("https://duck.ai", duckPage({
      menuRows: rows,
      onRowClick: `trigger.textContent = b.textContent; setMenu(false);`
    }));
    const discover = await op(page, { type: "maxrouter-op",
      op: "discover-models", siteId: "duckai", timeoutMs: 10000 });
    check("duck discover excludes UPGRADE row",
      discover.ok
      && discover.models.map((m) => m.value).join("|") === "m|llama-free",
      JSON.stringify(discover));
    const res = await duckChat(page,
      { label: "Claude Pro", value: "claude-pro" }, 10000);
    const counts = await page.evaluate(() =>
      [window.__rowClicks, window.__sends]);
    check("duck UPGRADE row unselectable",
      !res.ok && res.error === "BROWSER_MODEL_UNAVAILABLE"
      && res.dispatched === false && counts[0] === 0 && counts[1] === 0,
      JSON.stringify(res) + " counts=" + counts.join(","));
    await page.close();
  }
  assert.equal(failures, 0);
} finally { await browser.close(); }
});
