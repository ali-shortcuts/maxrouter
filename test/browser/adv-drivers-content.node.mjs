// Chromium fixture for the adversarial drivers lane in
// extension/content.js: exact model identity, duplicate picker
// rows, challenge/terms/quota scoping, busy exactness, DeepSeek
// quota gate, and virtualized follow-up identity. Fixture only.
import { chromium } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8");
const browser = await chromium.launch();
const STUB = `<script>
  window.__listener = null;
  window.chrome = { runtime: { id: "maxrouter-own-extension-id",
    onMessage: { addListener: (fn) => { window.__listener = fn; } } } };
  window.__op = (msg) => new Promise((resolve) => {
    const keep = window.__listener(msg,
      { id: "maxrouter-own-extension-id" }, resolve);
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" });
  });
  window.__state = () => new Promise((resolve) => {
    window.__listener({ type: "maxrouter-state" },
      { id: "maxrouter-own-extension-id" }, resolve);
  });
</script>`;
async function pageFor(origin, html, title = "") {
  const page = await browser.newPage();
  await page.route(origin + "/**", (route) =>
    route.fulfill({ contentType: "text/html",
      body: (title ? `<title>${title}</title>` : "") + STUB + html }));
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

// Duck page factory (trigger M selected, optional baseline/menu).
function duckPage({
  menuRows = `<button role="menuitemradio" data-testid="m" aria-checked="true">M</button>`,
  baseline = "OLD ANSWER", extra = "", onSend = "" } = {}) {
  return `<body>${extra}
    <button data-testid="model-picker-button" aria-expanded="false">M</button>
    <div id="menu" style="display:none">${menuRows}</div>
    <div id="answers">${baseline
      ? `<div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>${baseline}</p></div></div></div>`
      : ""}</div>
    <form method="post"><textarea name="user-prompt"></textarea><span id="sendSlot"></span></form>
    <script>
      window.__sends = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      const setMenu = (open) => { menu.style.display = open ? 'block' : 'none';
        trigger.setAttribute('aria-expanded', String(open)); };
      trigger.onclick = () => setMenu(menu.style.display === 'none');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setMenu(false); });
      menu.querySelectorAll('button').forEach(b => b.onclick = () => {
        menu.querySelectorAll('button').forEach(x =>
          x.setAttribute('aria-checked', String(x === b)));
        trigger.textContent = b.textContent.trim().split('\\n')[0];
        setMenu(false); });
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
            ${onSend || `answers.innerHTML += '<div><h3 data-response-heading="active">x</h3><div><div class="space-y-4 whitespace-normal"><p>NEW DUCK</p></div></div></div>';`}
          }, 300);
        };
      });
    </script>
  </body>`;
}
const duckChat = (page, model = { label: "M", value: "m" }, timeoutMs = 10000) =>
  op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model, prompt: "follow up", timeoutMs });

function arenaPage({ extra = "", pickerLabel = "Mention a model",
  options = "", answers = "", composerLabel = "Ask anything…",
  onSend = "" } = {}) {
  return `<body>
    <button role="combobox" aria-label="Mode">Chat</button>
    <button aria-label="Modality: Text">Modality</button>
    <button aria-label="Model">Model</button>
    ${extra}
    <div id="picker" style="display:none" role="dialog" aria-label="${pickerLabel}">
      <input role="combobox" aria-label="Search models">
      ${options || `<div role="option" aria-selected="true">Max Router</div>
      <div role="option" aria-selected="false">claude-fixture-1</div>`}
    </div>
    <div id="answers">${answers}</div>
    <textarea aria-label="${composerLabel}"></textarea>
    <script>
      window.__dispatches = 0; window.__selected = "Max Router";
      const picker = document.getElementById('picker');
      document.querySelector('button[aria-label=Model]').onclick =
        () => { picker.style.display = 'block'; };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') picker.style.display = 'none'; });
      picker.querySelectorAll('[role=option]').forEach((o) => o.onclick = () => {
        picker.querySelectorAll('[role=option]')
          .forEach((x) => x.setAttribute('aria-selected', 'false'));
        o.setAttribute('aria-selected', 'true');
        picker.style.display = 'none';
        window.__selected = o.textContent.trim().split('\\n')[0]; });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        let send = document.querySelector('button[aria-label="Send message"]');
        if (ta.value && !send) {
          send = document.createElement('button');
          send.setAttribute('aria-label', 'Send message');
          send.textContent = 'Send'; document.body.appendChild(send);
          send.onclick = () => { window.__dispatches++;
            const prompt = ta.value; ta.value = ''; send.remove();
            const bubble = document.createElement('div');
            bubble.textContent = prompt; document.body.appendChild(bubble);
            const stop = document.createElement('button');
            stop.setAttribute('aria-label', 'Stop'); stop.textContent = 'Stop';
            document.body.appendChild(stop);
            setTimeout(() => { stop.remove(); ${onSend || `
              const w = document.createElement('div');
              w.innerHTML = '<p>Arena answer: ' + prompt + '</p><div>'
                + '<button aria-label="Like">Like</button>'
                + '<button aria-label="Dislike">Dislike</button>'
                + '<button aria-label="Copy">Copy</button></div>';
              document.getElementById('answers').appendChild(w);`}
              ta.setAttribute('aria-label', 'Ask followup…'); }, 300); };
        }
        if (!ta.value && send) send.remove(); });
    </script>
  </body>`;
}
const trio = (text) => `<div><p>${text}</p><div>`
  + `<button aria-label="Like">Like</button>`
  + `<button aria-label="Dislike">Dislike</button>`
  + `<button aria-label="Copy">Copy</button></div></div>`;

function deepseekPage({ extra = "" } = {}) {
  return `<body>${extra}
    <div id="answers"></div>
    <div style="position:relative;width:700px;margin:200px auto">
      <textarea placeholder="Message DeepSeek" style="width:680px;height:60px"></textarea>
      <div>
        <button id="deepThink" style="color:rgb(30,30,30);background:rgb(240,240,240)">DeepThink</button>
        <button id="search" style="color:rgb(20,90,220);background:rgb(220,235,255)">Search</button>
        <button id="attach" style="width:32px;height:32px;margin-left:420px"></button>
        <button id="send" style="width:32px;height:32px"></button>
      </div>
    </div>
    <script>
      window.__sends = 0;
      const blue = 'color:rgb(20,90,220);background:rgb(220,235,255)';
      const neutral = 'color:rgb(30,30,30);background:rgb(240,240,240)';
      for (const id of ['deepThink','search']) {
        const el = document.getElementById(id);
        el.onclick = () => { el.style.cssText =
          el.style.color === 'rgb(20, 90, 220)' ? neutral : blue; };
      }
      const ta = document.querySelector('textarea');
      document.getElementById('send').onclick = () => {
        const prompt = ta.value; if (!prompt) return;
        window.__sends++; ta.value = '';
        setTimeout(() => {
          const wrap = document.createElement('div');
          wrap.innerHTML = '<div>DeepSeek answer: ' + prompt + '</div>'
            + '<button>Read aloud</button><button>Usage cost 0</button>';
          document.getElementById('answers').appendChild(wrap);
        }, 400);
      };
    </script>
  </body>`;
}

test("adv-drivers content edges", async () => {
try {
  // 1. Value matches but label is a different model: never dispatch.
  {
    const rows = `<button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="claude-haiku" aria-checked="false">Claude Sonnet</button>`;
    const page = await pageFor("https://duck.ai", duckPage({ menuRows: rows }));
    const res = await duckChat(page, { label: "Claude Haiku", value: "claude-haiku" });
    check("duck value/label mismatch fail closed", !res.ok
      && res.dispatched === false
      && await page.evaluate(() => window.__sends) === 0, JSON.stringify(res));
    await page.close();
  }
  // 2. Duplicate picker value with different labels: ambiguous.
  {
    const rows = `<button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
      <button role="menuitemradio" data-testid="m" aria-checked="false">M Two</button>`;
    const page = await pageFor("https://duck.ai", duckPage({ menuRows: rows }));
    const res = await op(page, { type: "maxrouter-op",
      op: "discover-models", siteId: "duckai", timeoutMs: 8000 });
    check("duck duplicate value ambiguous", !res.ok
      && res.error === "BROWSER_CATALOGUE_AMBIGUOUS", JSON.stringify(res));
    await page.close();
  }
  // 3. Quoted challenge prose in an answer is not a challenge.
  {
    const page = await pageFor("https://duck.ai", duckPage({
      baseline: "Security verification is a topic. Verify you are human flows explained." }));
    const res = await duckChat(page);
    check("duck quoted challenge prose still chats",
      res.ok && res.text === "NEW DUCK", JSON.stringify(res));
    await page.close();
  }
  // 4. State probe: conversation title + composer is ready.
  {
    const page = await pageFor("https://duck.ai", duckPage(),
      "Security verification help");
    const state = await page.evaluate(() => window.__state());
    check("state title prose ready", state.state === "ready",
      JSON.stringify(state));
    await page.close();
  }
  // 5. Terms dialog with an "I accept" control blocks pre-dispatch.
  {
    const page = await pageFor("https://duck.ai", duckPage({
      extra: `<div role="dialog" aria-label="Terms of Service">
        <p>Please review our Terms.</p><button>I accept</button></div>` }));
    const res = await duckChat(page);
    check("terms I-accept variant blocked", !res.ok
      && res.error === "BROWSER_TERMS_REQUIRED" && res.dispatched === false
      && await page.evaluate(() => window.__sends) === 0, JSON.stringify(res));
    await page.close();
  }
  // 6. Visible Turnstile widget (div, no iframe) is a challenge.
  {
    const page = await pageFor("https://duck.ai", duckPage({
      extra: `<div class="cf-turnstile" style="width:300px;height:65px"></div>` }));
    const res = await duckChat(page);
    check("turnstile div challenge", !res.ok
      && res.error === "BROWSER_CAPTCHA_REQUIRED" && res.dispatched === false
      && await page.evaluate(() => window.__sends) === 0, JSON.stringify(res));
    await page.close();
  }
  // 7. Gemma "Stopwatch" is not busy; drifted guest quota is login.
  {
    const page = await pageFor("https://gemmaai.online", `<body>
      <button aria-label="Stopwatch">Stopwatch</button>
      <div id="answers"><div class="chat-markdown bg-transparent text-foreground">OLD</div></div>
      <form method="post">
        <button type="button" aria-haspopup="menu" aria-expanded="false">Gemma 4 26B</button>
        <div id="menu" style="display:none"><div role="menuitem" aria-checked="true">Gemma 4 26B</div></div>
        <textarea placeholder="Ask Gemma AI"></textarea>
        <button type="submit" aria-label="Send message" disabled>Send</button>
      </form>
      <script>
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
        send.onclick = (e) => { e.preventDefault();
          const prompt = ta.value; ta.value = '';
          send.disabled = true;
          const bubble = document.createElement('div');
          bubble.textContent = prompt; document.body.appendChild(bubble);
          const stop = document.createElement('button');
          stop.setAttribute('aria-label', 'Stop generating');
          stop.textContent = 'Stop'; document.body.appendChild(stop);
          setTimeout(() => { stop.remove();
            document.querySelector('.chat-markdown')
            .textContent = 'NEW GEMMA'; }, 300); };
      </script></body>`);
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "gemma", model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
      prompt: "hi", timeoutMs: 10000 });
    check("gemma Stopwatch not busy", res.ok && res.text === "NEW GEMMA",
      JSON.stringify(res));
    await page.close();
  }
  {
    const page = await pageFor("https://gemmaai.online", `<body>
      <div style="position:relative;width:700px;margin:200px auto">
        <div>Guest quota exceeded — sign in to continue.
          <button>Continue with Google</button></div>
        <form method="post">
          <button type="button" aria-haspopup="menu">Gemma 4 26B</button>
          <textarea placeholder="Ask Gemma AI" style="width:680px;height:60px"></textarea>
          <button type="submit" aria-label="Send message">Send</button>
        </form>
      </div>
      <script>window.__clicks = 0;
        document.querySelector('button[aria-label="Send message"]').onclick =
          (e) => { e.preventDefault(); window.__clicks++; };</script></body>`);
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "gemma", model: { label: "Gemma 4 26B", value: "Gemma 4 26B" },
      prompt: "hi", timeoutMs: 5000 });
    check("gemma drifted guest quota is login stop", !res.ok
      && res.error === "BROWSER_LOGIN_REQUIRED" && res.dispatched === false
      && await page.evaluate(() => window.__clicks) === 0, JSON.stringify(res));
    await page.close();
  }
  // 8. Arena picker descriptions mentioning terms/quota are not gates.
  {
    const options = `<div role="option" aria-selected="true">Max Router
        <span>Great for terms and quota questions</span></div>
      <div role="option" aria-selected="false">claude-fixture-1</div>`;
    const page = await pageFor("https://arena.ai",
      arenaPage({ pickerLabel: "Choose a model", options }));
    const res = await op(page, { type: "maxrouter-op",
      op: "discover-models", siteId: "arena", timeoutMs: 10000 });
    check("arena picker prose not terms/quota gate", res.ok
      && res.models.length === 2, JSON.stringify(res));
    await page.close();
  }
  // 9. Arena answer quoting "Generating..." alone is not busy.
  {
    const page = await pageFor("https://arena.ai", arenaPage({
      answers: trio("Generating..."), composerLabel: "Ask followup…",
      onSend: `const w = document.createElement('div');
        w.innerHTML = '<p>Arena answer: ' + prompt + '</p><div>'
          + '<button aria-label="Like">Like</button>'
          + '<button aria-label="Dislike">Dislike</button>'
          + '<button aria-label="Copy">Copy</button></div>';
        document.getElementById('answers').prepend(w);` }));
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "next", timeoutMs: 10000 });
    check("arena quoted Generating not busy",
      res.ok && res.text === "Arena answer: next", JSON.stringify(res));
    await page.close();
  }
  // 10. Arena label/value mismatch never dispatches.
  {
    const page = await pageFor("https://arena.ai", arenaPage());
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena",
      model: { label: "Max Router", value: "claude-fixture-1" },
      prompt: "hi", timeoutMs: 8000 });
    check("arena label/value mismatch fail closed", !res.ok
      && res.dispatched === false
      && await page.evaluate(() => window.__dispatches) === 0,
      JSON.stringify(res));
    await page.close();
  }
  // 11. Arena virtualized follow-up: oldest answer drops as the new
  // one lands (count unchanged, last text changed) still completes.
  {
    const onSend = `
      const answers = document.getElementById('answers');
      answers.lastElementChild.remove();
      const w = document.createElement('div');
      w.innerHTML = '<p>NEW ARENA</p><div>'
        + '<button aria-label="Like">Like</button>'
        + '<button aria-label="Dislike">Dislike</button>'
        + '<button aria-label="Copy">Copy</button></div>';
      answers.prepend(w);`;
    // Reviewed Arena DOM order is newest-first.
    const page = await pageFor("https://arena.ai", arenaPage({
      answers: trio("SECOND") + trio("FIRST"),
      composerLabel: "Ask followup…", onSend }));
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "next", timeoutMs: 10000 });
    check("arena virtualized followup completes",
      res.ok && res.text === "NEW ARENA", JSON.stringify(res));
    await page.close();
  }
  // 12. DeepSeek quota alert blocks pre-dispatch; mismatch fails.
  {
    const page = await pageFor("https://chat.deepseek.com", deepseekPage({
      extra: `<div role="alert">Daily usage limit reached. Try again tomorrow.</div>` }));
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek",
      model: { label: "DeepSeek Chat (Search on)",
        value: "deepseek-chat:search-on+deepthink-off" },
      prompt: "hi", timeoutMs: 8000 });
    check("deepseek quota fail closed", !res.ok
      && res.error === "BROWSER_RATE_LIMITED" && res.dispatched === false
      && await page.evaluate(() => window.__sends) === 0, JSON.stringify(res));
    await page.close();
  }
  {
    const page = await pageFor("https://chat.deepseek.com", deepseekPage());
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "deepseek",
      model: { label: "DeepSeek Chat (Search on)",
        value: "deepseek-chat:search-off+deepthink-on" },
      prompt: "hi", timeoutMs: 8000 });
    check("deepseek label/value mismatch fail closed", !res.ok
      && res.error === "BROWSER_MODEL_UNAVAILABLE"
      && res.dispatched === false
      && await page.evaluate(() => window.__sends) === 0, JSON.stringify(res));
    await page.close();
  }
  // 13. Foreign sender (other extension / web page) is ignored:
  // no response, no dispatch, for both op and state probe.
  {
    const page = await pageFor("https://duck.ai", duckPage());
    const foreign = await page.evaluate(() => {
      let responded = false;
      const keepOp = window.__listener(
        { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
          model: { label: "M", value: "m" }, prompt: "hi",
          timeoutMs: 8000 },
        { id: "some-other-extension" }, () => { responded = true; });
      const keepState = window.__listener(
        { type: "maxrouter-state" }, {}, () => { responded = true; });
      return { keepOp, keepState, responded,
        sends: window.__sends };
    });
    check("foreign sender ignored, zero dispatch",
      foreign.keepOp === false && foreign.keepState === false
      && foreign.responded === false && foreign.sends === 0,
      JSON.stringify(foreign));
    const own = await page.evaluate(() => window.__state());
    check("own sender state still answered", own.state === "ready",
      JSON.stringify(own));
    await page.close();
  }
  assert.equal(failures, 0);
} finally { await browser.close(); }
});
