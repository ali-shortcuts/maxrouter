// Scan lane B (Arena + DeepSeek) existing-browser fixture
// regressions: an Arena @mention chip is Side-by-Side composer
// state, never a direct Chat+Text selection (isolated driver
// requires mentions === 0 at validate, draft phase included), so
// discovery/chat fail closed with zero dispatch while one is
// present — even when it names the exact selected label
// "Max Router". DeepSeek invented-model and Arena label-variant
// selections likewise dispatch nothing. Fixture evidence only.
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
async function pageFor(origin, html) {
  const page = await browser.newPage();
  await page.route(origin + "/**", (route) =>
    route.fulfill({ contentType: "text/html", body: STUB + html }));
  await page.goto(origin + "/");
  await page.addScriptTag({ content: contentJs });
  return page;
}
const op = (page, msg) => page.evaluate((m) => window.__op(m), msg);

const arenaFixture = (extra = "", pickerExtra = "") => `<body>
  <button role="combobox" aria-label="Mode">Chat</button>
  <button aria-label="Modality: Text">Modality</button>
  <button aria-label="Model">Model</button>
  ${extra}
  <div id="picker" style="display:none" role="dialog" aria-label="Mention a model">
    <input role="combobox" aria-label="Search models">
    <div role="option" aria-selected="true">Max Router</div>
    <div role="option" aria-selected="false">claude-fixture-1</div>
    ${pickerExtra}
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
            const box = document.getElementById('answers');
            box.insertBefore(w, box.firstChild); // DOM newest-first
            ta.setAttribute('aria-label', 'Ask followup…'); }, 300); };
      }
      if (!ta.value && send) send.remove(); });
  </script></body>`;

test("scan B arena/deepseek existing-browser gates", async () => {
  try {
    // Single @mention naming the exact selected label: Side-by-Side
    // state, not a direct selection. Chat + discovery fail closed.
    let page = await pageFor("https://arena.ai",
      arenaFixture('<button aria-label="@Max Router">@Max Router</button>'));
    let res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error, "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE");
    assert.equal(res.dispatched, false);
    assert.equal(await page.evaluate(() => window.__dispatches), 0);
    res = await op(page, { type: "maxrouter-op", op: "discover-models",
      siteId: "arena", timeoutMs: 8000 });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error, "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE");
    await page.close();

    // Mention appearing during fill (after select): the after-fill
    // re-verify fails closed pre-dispatch, own draft removed.
    page = await pageFor("https://arena.ai", arenaFixture());
    await page.evaluate(() => {
      const ta = document.querySelector("textarea");
      ta.addEventListener("input", () => {
        if (ta.value === "hi" && !document.getElementById("mention")) {
          const chip = document.createElement("button");
          chip.id = "mention"; chip.setAttribute("aria-label", "@Max Router");
          chip.textContent = "@Max Router"; document.body.appendChild(chip);
        }
      });
    });
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error, "BROWSER_ARENA_COMPOSER_SIDE_BY_SIDE");
    assert.equal(res.dispatched, false);
    assert.equal(await page.evaluate(() => window.__dispatches), 0);
    assert.equal(await page.evaluate(
      () => document.querySelector("textarea").value), "");
    await page.close();

    // Label variant is not the exact picker label: zero dispatch.
    page = await pageFor("https://arena.ai", arenaFixture());
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "MaxRouter", value: "MaxRouter" },
      prompt: "hi", timeoutMs: 8000 });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error, "BROWSER_MODEL_UNAVAILABLE");
    assert.equal(res.dispatched, false);
    assert.equal(await page.evaluate(() => window.__dispatches), 0);
    await page.close();

    // Clean direct chat + follow-up still work (no mention state).
    page = await pageFor("https://arena.ai", arenaFixture());
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "hello", timeoutMs: 10000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.text, "Ans: hello");
    res = await op(page, { type: "maxrouter-op", op: "chat-turn",
      siteId: "arena", model: { label: "Max Router", value: "Max Router" },
      prompt: "again", timeoutMs: 10000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.text, "Ans: again");
    assert.equal(await page.evaluate(() => window.__dispatches), 2);
    await page.close();

    // Surface rows in a drifted picker are not models: discovery
    // excludes Battle/Side-by-Side, selecting one dispatches zero.
    page = await pageFor("https://arena.ai", arenaFixture("",
      '<div role="option" aria-selected="false">Battle</div>'
      + '<div role="option" aria-selected="false">Side-by-Side</div>'));
    res = await op(page, { type: "maxrouter-op", op: "discover-models",
      siteId: "arena", timeoutMs: 8000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.models.map((m) => m.label),
      ["Max Router", "claude-fixture-1"]);
    for (const label of ["Battle", "Side-by-Side"]) {
      res = await op(page, { type: "maxrouter-op", op: "chat-turn",
        siteId: "arena", model: { label, value: label },
        prompt: "hi", timeoutMs: 8000 });
      assert.equal(res.ok, false, JSON.stringify(res));
      assert.equal(res.error, "BROWSER_MODEL_UNAVAILABLE");
      assert.equal(res.dispatched, false);
    }
    assert.equal(await page.evaluate(() => window.__dispatches), 0);
    await page.close();
  } finally { await browser.close(); }
});
