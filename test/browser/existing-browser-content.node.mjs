// Chromium fixture for extension/content.js bounded ops. Fixture
// evidence only: no real site, sign-in, or live claim.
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

test("content ops: four sites discover/chat/follow-up, fail-closed gates", async () => {
try {
// ---------- Duck ----------
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">GPT-5 mini</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="gpt-5-mini" aria-checked="true">GPT-5 mini</button>
      <button role="menuitemradio" data-testid="claude-haiku">Claude Haiku</button>
      <button role="menuitemradio" data-testid="locked-one" disabled>Locked One</button>
    </div>
    <div id="answers"></div>
    <form method="post"><textarea name="user-prompt"></textarea><span id="sendSlot"></span></form>
    <script>
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { const open = menu.style.display !== 'none';
        menu.style.display = open ? 'none' : 'block';
        trigger.setAttribute('aria-expanded', String(!open)); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      menu.querySelectorAll('button').forEach(b => b.onclick = () => {
        trigger.textContent = b.textContent;
        menu.querySelectorAll('button').forEach(x => x.setAttribute('aria-checked','false'));
        b.setAttribute('aria-checked','true');
        menu.style.display = 'none'; trigger.setAttribute('aria-expanded','false'); });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        document.getElementById('sendSlot').innerHTML =
          ta.value ? '<button type="button" aria-label="Ask">Ask</button>' : '';
        const send = document.querySelector('button[aria-label=Ask]');
        if (send) send.onclick = () => {
          const prompt = ta.value; ta.value = '';
          document.getElementById('sendSlot').innerHTML =
            '<button aria-label="Stop generating">Stop</button>';
          setTimeout(() => {
            document.getElementById('sendSlot').innerHTML = '';
            document.getElementById('answers').innerHTML +=
              '<div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>Answer to: ' + prompt + '</p></div></div></div>';
          }, 400);
        };
      });
    </script>
  </body>`);
  const discover = await op(page, { type: "maxrouter-op", op: "discover-models", siteId: "duckai", timeoutMs: 10000 });
  check("duck discover", discover.ok && discover.models.length === 2
    && discover.models[1].value === "claude-haiku", JSON.stringify(discover));
  const chat = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model: { label: "Claude Haiku", value: "claude-haiku" }, prompt: "hello duck", timeoutMs: 15000 });
  check("duck chat", chat.ok && chat.dispatched === true
    && chat.text.includes("Answer to: hello duck"), JSON.stringify(chat));
  const triggerText = await page.evaluate(() =>
    document.querySelector('[data-testid=model-picker-button]').textContent);
  check("duck model selected", triggerText === "Claude Haiku", triggerText);
  await page.close();
}

// ---------- Gemma ----------
{
  const page = await pageFor("https://gemmaai.online", `
  <body>
    <div id="answers"></div>
    <form method="post">
      <button type="button" aria-haspopup="menu" aria-expanded="false">Gemma 4 26B</button>
      <div id="menu" style="display:none">
        <div role="menuitem" aria-checked="true">Gemma 4 26B</div>
        <div role="menuitem">GPT-5.4 Mini <span>UPGRADE</span></div>
        <div role="menuitem">Llama Free</div>
      </div>
      <textarea placeholder="Ask Gemma AI"></textarea>
      <button type="submit" aria-label="Send message" disabled>Send</button>
    </form>
    <script>
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('button[aria-haspopup=menu]');
      trigger.onclick = () => { const open = menu.style.display !== 'none';
        menu.style.display = open ? 'none' : 'block';
        trigger.setAttribute('aria-expanded', String(!open)); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      menu.querySelectorAll('[role=menuitem]').forEach(item => item.onclick = () => {
        trigger.textContent = item.childNodes[0].textContent.trim();
        menu.querySelectorAll('[role=menuitem]').forEach(x =>
          x.setAttribute('aria-checked', String(x === item)));
        menu.style.display = 'none'; trigger.setAttribute('aria-expanded','false'); });
      const ta = document.querySelector('textarea');
      const send = document.querySelector('button[aria-label="Send message"]');
      ta.addEventListener('input', () => { send.disabled = !ta.value; });
      send.onclick = (e) => { e.preventDefault();
        const prompt = ta.value; ta.value = ''; send.disabled = true;
        const stop = document.createElement('button');
        stop.setAttribute('aria-label', 'Stop generating'); stop.textContent = 'Stop';
        document.body.appendChild(stop);
        setTimeout(() => { stop.remove();
          document.getElementById('answers').innerHTML =
            '<div class="chat-markdown bg-transparent text-foreground">Gemma reply: ' + prompt + '</div>';
        }, 400);
      };
    </script>
  </body>`);
  const discover = await op(page, { type: "maxrouter-op", op: "discover-models", siteId: "gemma", timeoutMs: 10000 });
  check("gemma discover excludes upgrade", discover.ok
    && discover.models.map(m => m.label).join("|") === "Gemma 4 26B|Llama Free",
    JSON.stringify(discover));
  const chat = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
    model: { label: "Llama Free", value: "Llama Free" }, prompt: "hi gemma", timeoutMs: 15000 });
  check("gemma chat", chat.ok && chat.text.includes("Gemma reply: hi gemma"),
    JSON.stringify(chat));
  await page.close();
}

// ---------- Gemma picker-open regressions (2026-12-25) ----------
// Owner evidence: Gemma discovery failed picker-open twice right
// after login. Fixtures: menu rendering >5 s after expanding, a
// swallowed first click, an already-expanded trigger that must not
// be toggled shut, a missing trigger, an ambiguous trigger, and an
// expanded trigger whose menu items never render. Cases run in
// parallel pages; stages must name the exact state.
{
  const gemmaPage = (triggerHtml, script) => pageFor(
    "https://gemmaai.online", `
  <body>
    <form method="post">
      ${triggerHtml}
      <div id="menu" style="display:none">
        <div role="menuitem" aria-checked="true">Gemma 4 26B</div>
        <div role="menuitem">Llama Free</div>
      </div>
      <textarea placeholder="Ask Gemma AI"></textarea>
      <button type="submit" aria-label="Send message" disabled>Send</button>
    </form>
    <script>
      window.__clicks = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('button[aria-haspopup=menu]');
      const show = () => { menu.style.display = 'block'; };
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        menu.style.display = 'none';
        trigger?.setAttribute('aria-expanded', 'false'); });
      ${script}
    </script>
  </body>`);
  const triggerBtn = (expanded) =>
    `<button type="button" aria-haspopup="menu" aria-expanded="${expanded}">Gemma 4 26B</button>`;
  const discover = (page, timeoutMs = 30000) => op(page,
    { type: "maxrouter-op", op: "discover-models", siteId: "gemma", timeoutMs });
  const clicksOf = (page) => page.evaluate(() => window.__clicks);
  await Promise.all([
    (async () => { // Menu renders 6.5 s after the click expands it.
      const page = await gemmaPage(triggerBtn(false), `
        trigger.onclick = () => { window.__clicks++;
          trigger.setAttribute('aria-expanded', 'true');
          setTimeout(show, 6500); };`);
      const res = await discover(page);
      check("gemma delayed picker >5s discovered, one click", res.ok
        && res.models.length === 2 && await clicksOf(page) === 1,
        JSON.stringify(res));
      await page.close();
    })(),
    (async () => { // First click swallowed; bounded re-click opens.
      const page = await gemmaPage(triggerBtn(false), `
        trigger.onclick = () => { window.__clicks++;
          if (window.__clicks < 2) return;
          trigger.setAttribute('aria-expanded', 'true'); show(); };`);
      const res = await discover(page);
      check("gemma swallowed first click re-clicked open", res.ok
        && res.models.length === 2 && await clicksOf(page) === 2,
        JSON.stringify(res));
      await page.close();
    })(),
    (async () => { // Already expanded: never toggled shut.
      const page = await gemmaPage(triggerBtn(true), `
        trigger.onclick = () => { window.__clicks++;
          trigger.setAttribute('aria-expanded', 'false');
          menu.style.display = 'none'; };
        setTimeout(show, 3000);`);
      const res = await discover(page);
      check("gemma already-expanded awaited, zero clicks", res.ok
        && res.models.length === 2 && await clicksOf(page) === 0,
        JSON.stringify(res));
      await page.close();
    })(),
    (async () => { // No trigger at all: precise missing stage.
      const page = await gemmaPage("", ``);
      const res = await discover(page);
      check("gemma missing trigger stage", !res.ok
        && res.error === "BROWSER_LAYOUT_CHANGED"
        && res.errorStage === "picker-trigger"
        && res.dispatched === false, JSON.stringify(res));
      await page.close();
    })(),
    (async () => { // Expanded but menu items never render.
      const page = await gemmaPage(triggerBtn(true), `
        trigger.onclick = () => { window.__clicks++; };`);
      const res = await discover(page);
      check("gemma expanded-no-menuitems stage, zero clicks", !res.ok
        && res.error === "BROWSER_LAYOUT_CHANGED"
        && res.errorStage === "picker-open-expanded"
        && res.dispatched === false && await clicksOf(page) === 0,
        JSON.stringify(res));
      await page.close();
    })(),
    (async () => { // Two menu triggers, neither provably the model one.
      const page = await pageFor("https://gemmaai.online", `
      <body>
        <div style="position:absolute;top:0;left:0">
          <button type="button" aria-haspopup="menu">Tools</button>
          <button type="button" aria-haspopup="menu">Gemma 4 26B</button>
        </div>
        <form method="post" style="margin-top:700px">
          <textarea placeholder="Ask Gemma AI"></textarea>
          <button type="submit" aria-label="Send message" disabled>Send</button>
        </form>
      </body>`);
      const res = await discover(page);
      check("gemma ambiguous trigger stage", !res.ok
        && res.error === "BROWSER_LAYOUT_CHANGED"
        && res.errorStage === "picker-trigger-ambiguous"
        && res.dispatched === false, JSON.stringify(res));
      await page.close();
    })()
  ]);
}

// ---------- Arena ----------
{
  const page = await pageFor("https://arena.ai", `
  <body>
    <button role="combobox" aria-label="Mode">Agent</button>
    <div id="modeList" style="display:none" role="listbox">
      <div role="option">Chat Direct chat</div>
      <div role="option">Agent Agentic</div>
    </div>
    <button aria-label="Modality: Image">Modality</button>
    <div id="modDialog" style="display:none" role="dialog" aria-label="Modality">
      <button>Text Chat with models</button>
      <button>Image Generate</button>
    </div>
    <button aria-label="Model">Model</button>
    <div id="picker" style="display:none" role="dialog" aria-label="Mention a model">
      <input role="combobox" aria-label="Search models">
      <div role="option" aria-selected="false">Max Router</div>
      <div role="option" aria-selected="false">claude-sonnet-4.5</div>
      <div role="option" aria-disabled="true">disabled-model</div>
    </div>
    <div id="answers" style="display:flex;flex-direction:column-reverse"></div>
    <div id="composerSlot">
      <textarea aria-label="Ask anything…"></textarea>
    </div>
    <script>
      const $ = (s) => document.querySelector(s);
      const mode = $('button[role=combobox]');
      mode.onclick = () => { $('#modeList').style.display = 'block'; };
      $('#modeList').querySelectorAll('[role=option]').forEach(o => o.onclick = () => {
        mode.textContent = o.textContent.split(' ')[0];
        $('#modeList').style.display = 'none'; });
      const modality = $('button[aria-label^="Modality:"]');
      modality.onclick = () => { $('#modDialog').style.display = 'block'; };
      $('#modDialog').querySelectorAll('button').forEach(b => b.onclick = () => {
        modality.setAttribute('aria-label', 'Modality: ' + b.textContent.split(' ')[0]);
        $('#modDialog').style.display = 'none'; });
      const picker = $('#picker');
      $('button[aria-label=Model]').onclick = () => { picker.style.display = 'block'; };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { picker.style.display = 'none';
          $('#modDialog').style.display = 'none'; $('#modeList').style.display = 'none'; } });
      picker.querySelectorAll('[role=option]').forEach(o => o.onclick = () => {
        picker.querySelectorAll('[role=option]').forEach(x => x.setAttribute('aria-selected','false'));
        o.setAttribute('aria-selected','true');
        picker.style.display = 'none';
        window.__selected = o.textContent; });
      const slot = $('#composerSlot');
      function wireComposer() {
        const ta = slot.querySelector('textarea');
        ta.addEventListener('input', () => {
          let send = slot.querySelector('button[aria-label="Send message"]');
          if (ta.value && !send) {
            send = document.createElement('button');
            send.setAttribute('aria-label', 'Send message'); send.textContent = 'Send';
            slot.appendChild(send);
            send.onclick = () => {
              const prompt = ta.value;
              const bubble = document.createElement('div');
              bubble.textContent = prompt; document.body.appendChild(bubble);
              slot.innerHTML = '<span>Generating...</span><button aria-label="Stop">Stop</button>';
              setTimeout(() => {
                const wrap = document.createElement('div');
                wrap.innerHTML = '<div>' + (window.__selected || 'model') + '</div>'
                  + '<p>Arena answer: ' + prompt + '</p>'
                  + '<div><button aria-label="Like">Like</button>'
                  + '<button aria-label="Dislike">Dislike</button>'
                  + '<button aria-label="Copy">Copy</button></div>';
                $('#answers').appendChild(wrap);
                slot.innerHTML = '<textarea aria-label="Ask followup…"></textarea>';
                wireComposer();
              }, 500);
            };
          }
          if (!ta.value && send) send.remove();
        });
      }
      wireComposer();
    </script>
  </body>`);
  const discover = await op(page, { type: "maxrouter-op", op: "discover-models", siteId: "arena", timeoutMs: 15000 });
  check("arena discover (mode/modality fixed, exact labels)", discover.ok
    && discover.models.map(m => m.label).join("|") === "Max Router|claude-sonnet-4.5",
    JSON.stringify(discover));
  const chat = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "arena",
    model: { label: "Max Router", value: "Max Router" }, prompt: "hello arena", timeoutMs: 20000 });
  check("arena chat", chat.ok && chat.text === "Arena answer: hello arena",
    JSON.stringify(chat));
  await page.close();
}


// ---------- Arena adversarial: locked badge, quota, select-no-take ----------
{
  const arenaPage = (extra) => pageFor("https://arena.ai", `
  <body>
    <button role="combobox" aria-label="Mode">Chat</button>
    <button aria-label="Modality: Text">Modality</button>
    <button aria-label="Model">Model</button>
    ${extra}
    <div id="picker" style="display:none" role="dialog" aria-label="Mention a model">
      <input role="combobox" aria-label="Search models">
      <div role="option" aria-selected="true">Max Router</div>
      <div role="option" aria-selected="false">claude-fixture-1</div>
      <div role="option" aria-selected="false">locked-fixture-9 <span>UPGRADE</span></div>
    </div>
    <div id="answers"></div>
    <textarea aria-label="Ask anything…"></textarea>
    <script>
      window.__dispatches = 0; window.__selected = "Max Router";
      const picker = document.getElementById('picker');
      document.querySelector('button[aria-label=Model]').onclick =
        () => { picker.style.display = 'block'; };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') picker.style.display = 'none'; });
      picker.querySelectorAll('[role=option]').forEach((o) => o.onclick = () => {
        if (window.__noSelect) { picker.style.display = 'none'; return; }
        picker.querySelectorAll('[role=option]')
          .forEach((x) => x.setAttribute('aria-selected', 'false'));
        o.setAttribute('aria-selected', 'true');
        picker.style.display = 'none';
        window.__selected = o.textContent.trim(); });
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
            setTimeout(() => { stop.remove();
              const w = document.createElement('div');
              w.innerHTML = '<div>' + window.__selected + '</div><p>Ans: '
                + prompt + '</p><div><button aria-label="Like">Like</button>'
                + '<button aria-label="Dislike">Dislike</button>'
                + '<button aria-label="Copy">Copy</button></div>';
              document.getElementById('answers').appendChild(w);
              ta.setAttribute('aria-label', 'Ask followup…'); }, 300); };
        }
        if (!ta.value && send) send.remove(); });
    </script>
  </body>`);
  { // Locked-badge row is never advertised as selectable.
    const page = await arenaPage("");
    const res = await op(page, { type: "maxrouter-op",
      op: "discover-models", siteId: "arena", timeoutMs: 10000 });
    check("arena discover excludes locked-badge row", res.ok
      && res.models.map((m) => m.label).join("|")
        === "Max Router|claude-fixture-1", JSON.stringify(res));
    await page.close();
  }
  { // Quota banner: exact rate-limit stop, zero dispatch.
    const page = await arenaPage(
      `<div role="alert">Daily limit reached. Upgrade to continue.</div>`);
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "hi", timeoutMs: 8000 });
    check("arena quota fail closed exact", !res.ok
      && res.error === "BROWSER_RATE_LIMITED" && res.dispatched === false
      && await page.evaluate(() => window.__dispatches) === 0,
      JSON.stringify(res));
    await page.close();
  }
  { // Select click that only closes the dialog must not dispatch to
    // the model that stayed selected.
    const page = await arenaPage("");
    await page.evaluate(() => { window.__noSelect = true; });
    const res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena",
      model: { label: "claude-fixture-1", value: "claude-fixture-1" },
      prompt: "hi", timeoutMs: 8000 });
    check("arena select-no-take fail closed zero dispatch", !res.ok
      && res.error === "BROWSER_ARENA_IDENTITY_DRIFT"
      && res.dispatched === false
      && await page.evaluate(() => window.__dispatches) === 0,
      JSON.stringify(res));
    await page.close();
  }
}

// ---------- DeepSeek ----------
{
  const page = await pageFor("https://chat.deepseek.com", `
  <body>
    <div id="answers"></div>
    <div id="composerWrap" style="position:relative;width:700px;margin:200px auto">
      <textarea placeholder="Message DeepSeek" style="width:680px;height:60px"></textarea>
      <div>
        <button id="deepThink" style="color:rgb(30,30,30);background:rgb(240,240,240)">DeepThink</button>
        <button id="search" style="color:rgb(20,90,220);background:rgb(220,235,255)">Search</button>
        <button id="attach" style="width:32px;height:32px;margin-left:420px"></button>
        <button id="send" style="width:32px;height:32px"></button>
      </div>
    </div>
    <script>
      const blue = 'color:rgb(20,90,220);background:rgb(220,235,255)';
      const neutral = 'color:rgb(30,30,30);background:rgb(240,240,240)';
      for (const id of ['deepThink','search']) {
        const el = document.getElementById(id);
        el.onclick = () => { el.style.cssText =
          el.style.color.includes('220') || el.style.color === 'rgb(20, 90, 220)' ? neutral : blue; };
      }
      const ta = document.querySelector('textarea');
      document.getElementById('send').onclick = () => {
        const prompt = ta.value; if (!prompt) return;
        ta.value = '';
        const bubble = document.createElement('div');
        bubble.textContent = prompt; document.body.appendChild(bubble);
        const stop = document.createElement('button');
        stop.setAttribute('aria-label', 'Stop'); stop.textContent = 'Stop';
        document.body.appendChild(stop);
        setTimeout(() => { stop.remove();
          const wrap = document.createElement('div');
          const body = 'DeepSeek answer: ' + prompt;
          wrap.innerHTML = '<div>' + body + '</div><div>' + body + '</div>'
            + '<button>Read aloud</button><button>Usage cost 0</button>';
          document.getElementById('answers').appendChild(wrap);
        }, 400);
      };
    </script>
  </body>`);
  const discover = await op(page, { type: "maxrouter-op", op: "discover-models", siteId: "deepseek", timeoutMs: 10000 });
  check("deepseek discover four modes", discover.ok && discover.models.length === 4
    && discover.models[0].label === "DeepSeek Chat (Search on)"
    && discover.models[3].label === "DeepSeek Chat (Search off)",
    JSON.stringify(discover));
  // current: Search on, DeepThink off -> select DeepThink only (search off, deepthink on)
  const chat = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "deepseek",
    model: { label: "DeepSeek Chat (DeepThink)", value: "deepseek-chat:search-off+deepthink-on" },
    prompt: "hi deepseek", timeoutMs: 15000 });
  check("deepseek chat duplicated body faithful", chat.ok
    && chat.text === "DeepSeek answer: hi deepseek\nDeepSeek answer: hi deepseek",
    JSON.stringify(chat));
  const states = await page.evaluate(() => [
    document.getElementById('deepThink').style.color,
    document.getElementById('search').style.color]);
  check("deepseek toggles landed", states[0].includes('220') && !states[1].includes('220'),
    states.join(" / "));
  await page.close();
}

// ---------- fail-closed: challenge + login + uncertain ----------
{
  const page = await pageFor("https://duck.ai",
    `<body><h1>Just a moment...</h1><p>Checking your browser</p></body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model: { label: "X", value: "x" }, prompt: "hi", timeoutMs: 5000 });
  check("challenge fail closed", !res.ok && res.error === "BROWSER_CAPTCHA_REQUIRED"
    && res.dispatched === false, JSON.stringify(res));
  await page.close();
}
{
  const page = await pageFor("https://chat.deepseek.com",
    `<body><input type="password"><button>Log in</button>
     <button>Log in with Google</button></body>`);
  const res = await op(page, { type: "maxrouter-op", op: "discover-models", siteId: "deepseek", timeoutMs: 5000 });
  check("deepseek login wall", !res.ok && res.error === "BROWSER_LOGIN_REQUIRED"
    && res.dispatched === false, JSON.stringify(res));
  await page.close();
}
{
  // Send click happens but no reply ever: uncertain, dispatched, once.
  const page = await pageFor("https://duck.ai", `
  <body>
    <button data-testid="model-picker-button" aria-expanded="false">M</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="m" aria-checked="true">M</button>
    </div>
    <form method="post"><textarea name="user-prompt"></textarea><span id="s"></span></form>
    <script>
      window.__clicks = 0;
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      const setMenu = (open) => { menu.style.display = open ? 'block' : 'none';
        trigger.setAttribute('aria-expanded', String(open)); };
      trigger.onclick = () => setMenu(menu.style.display === 'none');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setMenu(false); });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        document.getElementById('s').innerHTML =
          ta.value ? '<button type="button" aria-label="Send">Send</button>' : '';
        const send = document.querySelector('button[aria-label=Send]');
        if (send) send.onclick = () => { window.__clicks++; ta.value = ''; };
      });
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model: { label: "M", value: "m" }, prompt: "hi", timeoutMs: 3000 });
  const clicks = await page.evaluate(() => window.__clicks);
  check("uncertain no resend", !res.ok && res.error === "BROWSER_TURN_UNCERTAIN"
    && res.dispatched === true && clicks === 1,
    JSON.stringify(res) + " clicks=" + clicks);
  await page.close();
}

{
  // Gemma guest-quota banner already up: precise login stop, zero sends.
  const page = await pageFor("https://gemmaai.online", `
  <body>
    <div style="position:relative;width:700px;margin:200px auto">
      <div>Guest quota exceeded. Please sign in to continue.
        <button>Continue with Google</button></div>
      <form method="post">
        <button type="button" aria-haspopup="menu">Gemma 4 26B</button>
        <textarea placeholder="Ask Gemma AI" style="width:680px;height:60px"></textarea>
        <button type="submit" aria-label="Send message">Send</button>
      </form>
    </div>
    <script>
      window.__clicks = 0;
      document.querySelector('button[aria-label="Send message"]').onclick =
        (e) => { e.preventDefault(); window.__clicks++; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "gemma",
    model: { label: "Gemma 4 26B", value: "Gemma 4 26B" }, prompt: "hi", timeoutMs: 5000 });
  const clicks = await page.evaluate(() => window.__clicks);
  check("gemma quota fail closed", !res.ok
    && res.error === "BROWSER_LOGIN_REQUIRED"
    && res.dispatched === false && clicks === 0,
    JSON.stringify(res) + " clicks=" + clicks);
  await page.close();
}

{
  // A composer that rewrites the prompt (newlines collapsed) must
  // fail closed pre-dispatch, never send the altered text.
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
      const setMenu = (open) => { menu.style.display = open ? 'block' : 'none';
        trigger.setAttribute('aria-expanded', String(open)); };
      trigger.onclick = () => setMenu(menu.style.display === 'none');
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') setMenu(false); });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        const flat = ta.value.replace(/\\n/g, ' ');
        if (flat !== ta.value) ta.value = flat;
      });
      document.querySelector('button[aria-label=Send]').onclick =
        () => { window.__clicks++; };
    </script>
  </body>`);
  const res = await op(page, { type: "maxrouter-op", op: "chat-turn", siteId: "duckai",
    model: { label: "M", value: "m" }, prompt: "line1\nline2", timeoutMs: 8000 });
  const clicks = await page.evaluate(() => window.__clicks);
  check("altered prompt never dispatched", !res.ok
    && res.dispatched === false && clicks === 0,
    JSON.stringify(res) + " clicks=" + clicks);
  await page.close();
}

// M8: hidden login/composer never decide state; visible ones do,
// with the closed-enum authState sub-cause and no page text.
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <div style="display:none">
      <input type="password"><button>Log in</button>
      <textarea name="hidden-composer"></textarea>
    </div>
    <textarea name="user-prompt"></textarea>
  </body>`);
  const ready = await op(page, { type: "maxrouter-state" });
  check("hidden login ignored, visible composer ready",
    ready.state === "ready" && ready.authState === undefined,
    JSON.stringify(ready));
  await page.close();
  const wall = await pageFor("https://duck.ai", `
  <body>
    <div style="display:none"><textarea name="hidden"></textarea></div>
    <input type="password">
  </body>`);
  const login = await op(wall, { type: "maxrouter-state" });
  check("visible password is login-required/password-form",
    login.state === "login-required"
      && login.authState === "password-form",
    JSON.stringify(login));
  await wall.close();
}

// Audit ext A: the state probe reports the op guard's exact gate,
// never "ready" from a visible composer beside login/quota/
// challenge/Terms. Fixture evidence only.
{
  const stateOf = async (origin, html) => {
    const page = await pageFor(origin, html);
    const state = await op(page, { type: "maxrouter-state" });
    await page.close();
    return state;
  };
  const arenaLogin = await stateOf("https://arena.ai", `<body>
    <button>Sign in</button>
    <textarea placeholder="Ask anything"></textarea></body>`);
  check("probe arena composer+sign-in is login-required",
    arenaLogin.state === "login-required"
      && arenaLogin.authState === "sign-in-control",
    JSON.stringify(arenaLogin));
  const arenaQuota = await stateOf("https://arena.ai", `<body>
    <div role="alert">Usage limit reached for today</div>
    <textarea placeholder="Ask anything"></textarea></body>`);
  check("probe arena quota banner is rate-limited",
    arenaQuota.state === "rate-limited"
      && arenaQuota.authState === "quota-limit"
      && arenaQuota.quotaGate === "limit",
    JSON.stringify(arenaQuota));
  const arenaTerms = await stateOf("https://arena.ai", `<body>
    <div role="dialog">Please review our Terms of service to continue</div>
    <textarea placeholder="Ask anything"></textarea></body>`);
  check("probe arena Terms dialog is terms-required",
    arenaTerms.state === "terms-required",
    JSON.stringify(arenaTerms));
  const gemmaGuest = await stateOf("https://gemmaai.online", `<body>
    <div><p>Guest quota exceeded. Please sign in to continue.</p>
    <button>Continue with Google</button></div>
    <textarea placeholder="Ask Gemma AI"></textarea></body>`);
  check("probe gemma guest quota is login-required/guest",
    gemmaGuest.state === "login-required"
      && gemmaGuest.authState === "guest-quota"
      && gemmaGuest.quotaGate === "guest",
    JSON.stringify(gemmaGuest));
  const duckChallenge = await stateOf("https://duck.ai", `<body>
    <div role="dialog">Verify you are human</div>
    <textarea name="user-prompt"></textarea></body>`);
  check("probe challenge dialog over composer is challenge",
    duckChallenge.state === "challenge",
    JSON.stringify(duckChallenge));
  const deepseekQuota = await stateOf("https://chat.deepseek.com", `<body>
    <div role="alert">Daily limit reached, try again later</div>
    <textarea placeholder="Message DeepSeek"></textarea></body>`);
  check("probe deepseek daily limit is rate-limited",
    deepseekQuota.state === "rate-limited"
      && deepseekQuota.quotaGate === "limit",
    JSON.stringify(deepseekQuota));
  const page = await pageFor("https://duck.ai",
    `<body><textarea name="user-prompt"></textarea></body>`);
  const refused = await op(page, { type: "maxrouter-op",
    op: "chat-turn", siteId: "duckai",
    model: { label: "M", value: "m" }, prompt: "hi",
    timeoutMs: 600001 });
  check("op timeout past aligned 600s bound refused naming field",
    refused.ok === false
      && refused.error === "BROWSER_REQUEST_INVALID"
      && refused.field === "timeoutMs"
      && refused.dispatched === false,
    JSON.stringify(refused));
  await page.close();
}

// ---------- Duck fresh-thread rollover (lane 3) ----------
// A fresh session / model-test probe must start a fresh thread in
// the one tab: reviewed New Chat click, empty-thread proof, then
// dispatch. Without a unique New Chat control it fails closed
// not-dispatched instead of mixing into the previous thread.
{
  const page = await pageFor("https://duck.ai", `
  <body>
    <button id="newChat">New Chat</button>
    <button data-testid="model-picker-button" aria-expanded="false">GPT-5 mini</button>
    <div id="menu" style="display:none">
      <button role="menuitemradio" data-testid="gpt-5-mini" aria-checked="true">GPT-5 mini</button>
      <button role="menuitemradio" data-testid="claude-haiku">Claude Haiku</button>
    </div>
    <div id="answers"><div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>Old answer</p></div></div></div></div>
    <form method="post"><textarea name="user-prompt"></textarea><span id="sendSlot"></span></form>
    <script>
      window.__newChatClicks = 0;
      document.getElementById('newChat').onclick = () => {
        window.__newChatClicks++;
        document.getElementById('answers').innerHTML = '';
        // Positive fresh transition (cycle 18 Y2): answers
        // disappearing alone no longer proves a fresh thread;
        // the reviewed New Chat navigation changes the URL.
        history.pushState({}, '', '/fresh');
      };
      const menu = document.getElementById('menu');
      const trigger = document.querySelector('[data-testid=model-picker-button]');
      trigger.onclick = () => { const open = menu.style.display !== 'none';
        menu.style.display = open ? 'none' : 'block';
        trigger.setAttribute('aria-expanded', String(!open)); };
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { menu.style.display = 'none';
          trigger.setAttribute('aria-expanded', 'false'); } });
      menu.querySelectorAll('button').forEach(b => b.onclick = () => {
        trigger.textContent = b.textContent;
        menu.querySelectorAll('button').forEach(x => x.setAttribute('aria-checked','false'));
        b.setAttribute('aria-checked','true');
        menu.style.display = 'none'; trigger.setAttribute('aria-expanded','false'); });
      const ta = document.querySelector('textarea');
      ta.addEventListener('input', () => {
        document.getElementById('sendSlot').innerHTML =
          ta.value ? '<button type="button" aria-label="Ask">Ask</button>' : '';
        const send = document.querySelector('button[aria-label=Ask]');
        if (send) send.onclick = () => {
          const prompt = ta.value; ta.value = '';
          const bubble = document.createElement('div');
          bubble.textContent = prompt; document.body.appendChild(bubble);
          document.getElementById('sendSlot').innerHTML =
            '<button aria-label="Stop generating">Stop</button>';
          setTimeout(() => {
            document.getElementById('sendSlot').innerHTML = '';
            document.getElementById('answers').innerHTML +=
              '<div><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal"><p>Answer to: ' + prompt + '</p></div></div></div>';
          }, 300);
        };
      });
    </script>
  </body>`);
  const fresh = await op(page, { type: "maxrouter-op", op: "chat-turn",
    siteId: "duckai", model: { label: "Claude Haiku", value: "claude-haiku" },
    prompt: "hi", timeoutMs: 15000, freshConversation: true });
  check("duck fresh rollover dispatches in fresh thread",
    fresh.ok && fresh.dispatched === true
      && fresh.text.includes("Answer to: hi"), JSON.stringify(fresh));
  const clicks = await page.evaluate(() => window.__newChatClicks);
  check("duck fresh rollover clicked New Chat once", clicks === 1,
    String(clicks));
  // Remove the New Chat control: the next fresh turn must refuse
  // not-dispatched rather than send into the existing thread.
  await page.evaluate(() =>
    document.getElementById('newChat').remove());
  const refusedFresh = await op(page, { type: "maxrouter-op",
    op: "chat-turn", siteId: "duckai",
    model: { label: "GPT-5 mini", value: "gpt-5-mini" },
    prompt: "hi", timeoutMs: 15000, freshConversation: true });
  check("duck fresh without New Chat fails closed not-dispatched",
    refusedFresh.ok === false
      && refusedFresh.error === "BROWSER_LAYOUT_CHANGED"
      && refusedFresh.errorStage === "new-chat"
      && refusedFresh.dispatched === false,
    JSON.stringify(refusedFresh));
  const badFlag = await op(page, { type: "maxrouter-op",
    op: "chat-turn", siteId: "duckai",
    model: { label: "GPT-5 mini", value: "gpt-5-mini" },
    prompt: "hi", timeoutMs: 15000, freshConversation: "yes" });
  check("duck freshConversation non-boolean refused",
    badFlag.ok === false && badFlag.error === "BROWSER_REQUEST_INVALID"
      && badFlag.dispatched === false, JSON.stringify(badFlag));
  await page.close();
}

assert.equal(failures, 0);
} finally { await browser.close(); }
});
