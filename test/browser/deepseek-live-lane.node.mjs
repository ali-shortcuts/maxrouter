// DeepSeek live-lane regressions (owner bug export 2026-12-25:
// BROWSER_LAYOUT_CHANGED innerStage=deepseek-unnamed-buttons,
// repeat 6 / streak 14, no success ever). Fixture evidence only:
// no real site, sign-in, or live claim. The reviewed surface proof
// demanded exactly two unnamed <button> elements; every shape
// below is a plausible live rendering of the same evidenced
// attachment+send row (role=button divs, a named attachment, the
// evidenced "Message is empty" send tooltip as a title, a third
// row icon, answer-action icons above the composer) that the old
// proof rejected forever, plus the precise sub-stage shapes that
// must still fail closed with zero dispatch.
import { chromium } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const contentJs = await readFile(
  new URL("../../extension/content.js", import.meta.url), "utf8");
const browser = await chromium.launch({ headless: true,
  executablePath: process.env.MAXROUTER_TEST_CHROMIUM
    || chromium.executablePath() });
const STUB = `<script>
  window.__listener = null;
  window.chrome = { runtime: { onMessage: { addListener: (fn) => { window.__listener = fn; } } } };
  window.__op = (msg) => new Promise((resolve) => {
    const keep = window.__listener(msg, {}, resolve);
    if (!keep) resolve({ ok: false, error: "NO_ASYNC" });
  });
  window.__state = () => new Promise((resolve) => {
    window.__listener({ type: "maxrouter-state" }, {}, resolve);
  });
</script>`;

async function pageFor(html, path = "/") {
  const page = await browser.newPage();
  await page.route("https://chat.deepseek.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: STUB + html }));
  await page.goto("https://chat.deepseek.com" + path);
  await page.addScriptTag({ content: contentJs });
  return page;
}
const op = (page, msg) => page.evaluate((m) => window.__op(m), msg);
const discover = (page) => op(page, { type: "maxrouter-op",
  op: "discover-models", siteId: "deepseek", timeoutMs: 10000 });
const chat = (page) => op(page, { type: "maxrouter-op", op: "chat-turn",
  siteId: "deepseek",
  model: { label: "DeepSeek Chat (Search on)",
    value: "deepseek-chat:search-on+deepthink-off" },
  prompt: "hi deepseek", timeoutMs: 15000 });

// Signed-in surface: composer, DeepThink off / Search on toggles,
// caller-supplied icon row, scripted reply with the evidenced
// Read aloud + Usage cost action row. Icon clicks are recorded.
function surface(icons, extra = "") {
  return `<body>
    <div id="answers"></div>${extra}
    <div style="position:relative;width:700px;margin:200px auto">
      <textarea placeholder="Message DeepSeek"
        style="width:680px;height:60px"></textarea>
      <div style="position:relative;height:44px">
        <button id="deepThink"
          style="color:rgb(30,30,30);background:rgb(240,240,240)">DeepThink</button>
        <button id="search"
          style="color:rgb(20,90,220);background:rgb(220,235,255)">Search</button>
        ${icons}
      </div>
    </div>
    <script>
      window.__clicks = [];
      const blue = 'color:rgb(20,90,220);background:rgb(220,235,255)';
      const neutral = 'color:rgb(30,30,30);background:rgb(240,240,240)';
      for (const id of ['deepThink','search']) {
        const el = document.getElementById(id);
        el.onclick = () => { el.style.cssText =
          el.style.color.includes('220') ? neutral : blue; };
      }
      const ta = document.querySelector('textarea');
      for (const el of document.querySelectorAll('[data-icon]')) {
        el.addEventListener('click', () => {
          window.__clicks.push(el.dataset.icon);
          if (el.dataset.icon !== 'send') return;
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
          }, 300);
        });
      }
    </script></body>`;
}
const icon = (id, attrs = "", tag = "button", right = 0) =>
  `<${tag} data-icon="${id}" ${attrs}
    style="position:absolute;right:${right}px;top:4px;width:32px;height:32px"></${tag}>`;

test("deepseek unnamed-buttons root cause shapes", async () => {
  try {
    // A. Attachment/send rendered as role=button divs (the toggles
    // and New chat are generic clickables in the evidence; the
    // a11y "button" need not be a <button> element).
    {
      const page = await pageFor(surface(
        icon("attach", `role="button"`, "div", 44)
        + icon("send", `role="button"`, "div", 0)));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      assert.equal(found.models.length, 4);
      const reply = await chat(page);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(await page.evaluate(() => window.__clicks),
        ["send"]);
      await page.close();
    }
    // B. Send carries the evidenced empty-composer tooltip as a
    // title, so it is named exactly when discovery runs (empty
    // composer) and the old unnamed count was one forever.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", `title="Message is empty"`, "button", 0)));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      const reply = await chat(page);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(await page.evaluate(() => window.__clicks),
        ["send"]);
      await page.close();
    }
    // C. Attachment is named, send is the unnamed rightmost icon.
    {
      const page = await pageFor(surface(
        icon("attach", `aria-label="Attach files"`, "button", 44)
        + icon("send", "", "button", 0)));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      const reply = await chat(page);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(await page.evaluate(() => window.__clicks),
        ["send"]);
      await page.close();
    }
    // D. A third unnamed row icon left of attachment+send: the
    // evidenced send position is the bottom-right corner, so the
    // unique rightmost row icon is send, never the extra icon.
    {
      const page = await pageFor(surface(
        icon("mic", "", "button", 88)
        + icon("attach", "", "button", 44)
        + icon("send", "", "button", 0)));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      const reply = await chat(page);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(await page.evaluate(() => window.__clicks),
        ["send"]);
      await page.close();
    }
    // E. Unnamed answer-action icons above the composer are not
    // composer icons and must not break the exact pair proof.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0),
        `<div style="position:absolute;right:60px;top:150px">
           <button style="width:28px;height:28px"></button>
           <button style="width:28px;height:28px"></button>
         </div>`));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      await page.close();
    }
    // F. One icon only: attach-alone vs send-alone is unproven.
    {
      const page = await pageFor(surface(icon("send", "", "button", 0)));
      const found = await discover(page);
      assert.equal(found.ok, false, JSON.stringify(found));
      assert.equal(found.error, "BROWSER_LAYOUT_CHANGED");
      assert.equal(found.errorStage, "deepseek-send-single");
      assert.equal(found.dispatched, false);
      await page.close();
    }
    // G. Rightmost row icon is a voice control and no evidenced
    // send name exists: precise voice sub-stage, never clicked.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("voice", `aria-label="Voice input"`, "button", 0)));
      const reply = await chat(page);
      assert.equal(reply.ok, false, JSON.stringify(reply));
      assert.equal(reply.errorStage, "deepseek-send-voice");
      assert.equal(reply.dispatched, false);
      assert.deepEqual(await page.evaluate(() => window.__clicks), []);
      await page.close();
    }
    // H. No icon row at all names its exact sub-stage.
    {
      const page = await pageFor(surface(""));
      const found = await discover(page);
      assert.equal(found.ok, false, JSON.stringify(found));
      assert.equal(found.errorStage, "deepseek-send-none");
      await page.close();
    }
    // I. Composer + visible Log in control: DeepSeek has no guest
    // composer, so this is a login stop (Arena parity), never
    // ready/discover/chat beside a sign-in control.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0),
        `<button>Log in</button>`));
      const state = await page.evaluate(() => window.__state());
      assert.equal(state.state, "login-required", JSON.stringify(state));
      assert.equal(state.authState, "sign-in-control");
      const found = await discover(page);
      assert.equal(found.error, "BROWSER_LOGIN_REQUIRED");
      assert.equal(found.authState, "sign-in-control");
      await page.close();
    }
    // J. Toggles hydrate after the composer: bounded surface
    // wait, not a single-shot layout failure.
    {
      const html = surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0))
        .replace(`id="deepThink"`, `id="deepThink" style="display:none"`)
        .replace(`id="search"`, `id="search" style="display:none"`);
      const page = await pageFor(html);
      await page.evaluate(() => setTimeout(() => {
        for (const id of ["deepThink", "search"])
          document.getElementById(id).style.display = "";
      }, 700));
      const found = await discover(page);
      assert.equal(found.ok, true, JSON.stringify(found));
      await page.close();
    }
    // K. Verification banner is its exact sub-cause, not a
    // flattened session-expired; site-error banner is precise.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0),
        `<div role="alert">Verify your account: enter the verification code</div>`));
      const found = await discover(page);
      assert.equal(found.error, "BROWSER_LOGIN_REQUIRED",
        JSON.stringify(found));
      assert.equal(found.authState, "verification-required");
      assert.equal(found.errorStage, "deepseek-verification-banner");
      await page.close();
    }
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0),
        `<div role="alert">Something went wrong. Failed to send.</div>`));
      const state = await page.evaluate(() => window.__state());
      assert.equal(state.state, "site-error", JSON.stringify(state));
      const found = await discover(page);
      assert.equal(found.error, "BROWSER_SITE_ERROR",
        JSON.stringify(found));
      assert.equal(found.errorStage, "deepseek-site-error-banner");
      assert.equal(found.dispatched, false);
      await page.close();
    }
    // L. Capacity banner distinguishes from quota banner.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0),
        `<div role="alert">Server is busy, try again later</div>`));
      const found = await discover(page);
      assert.equal(found.error, "BROWSER_RATE_LIMITED",
        JSON.stringify(found));
      assert.equal(found.errorStage, "deepseek-capacity-banner");
      await page.close();
    }
    // M. Send click with no dispatch evidence (composer keeps
    // the prompt, no busy, no answer) stops uncertain early with
    // its exact stage, dispatched once, never resent.
    {
      const html = surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0))
        .replace("if (el.dataset.icon !== 'send') return;",
          "return;");
      const page = await pageFor(html);
      const started = Date.now();
      const reply = await chat(page);
      assert.equal(reply.ok, false, JSON.stringify(reply));
      assert.equal(reply.error, "BROWSER_TURN_UNCERTAIN");
      assert.equal(reply.errorStage, "deepseek-dispatch-evidence");
      assert.equal(reply.dispatched, true);
      assert.ok(Date.now() - started < 12000,
        "evidence stop must not burn the whole chat deadline");
      assert.deepEqual(await page.evaluate(() => window.__clicks),
        ["send"]);
      await page.close();
    }
    // N. Unknown mode identity names its exact stage.
    {
      const page = await pageFor(surface(
        icon("attach", "", "button", 44)
        + icon("send", "", "button", 0)));
      const reply = await op(page, { type: "maxrouter-op",
        op: "chat-turn", siteId: "deepseek",
        model: { label: "DeepSeek Chat (Turbo)",
          value: "deepseek-chat:turbo" },
        prompt: "hi", timeoutMs: 10000 });
      assert.equal(reply.error, "BROWSER_MODEL_UNAVAILABLE",
        JSON.stringify(reply));
      assert.equal(reply.errorStage, "deepseek-model");
      assert.equal(reply.dispatched, false);
      await page.close();
    }
  } finally { await browser.close(); }
});
