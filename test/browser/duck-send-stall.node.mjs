// Duck.ai send drift + stall fixtures (probe evidence 2026-12-19,
// headed Chromium/Xvfb, datacenter egress): the picker held 10
// menuitemradio rows (6 enabled, 4 disabled Plus/Pro, GPT-6 Luna
// checked) plus a non-model "Try for free" menuitem;
// button[aria-label="Send"] matched 0, the empty composer showed a
// DISABLED "Ask" submit that typing enabled; one dispatch then
// stalled 90 s with the active heading present, assistant selector
// n=0, Stop visible throughout, div[data-message-actions] n=1 while
// generating, and one HTTP 418. These fixtures reproduce that shape
// against the production Duck selectors on a LOCAL page only: no
// live dispatch, no CAPTCHA handling, no network.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { assertReady, discoverModels, sendChat } from "../../src/browser/ui.mjs"

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MAXROUTER_TEST_CHROMIUM ? { executablePath: process.env.MAXROUTER_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"]
  })
})
after(async () => { await browser?.close() })

const site = siteById("duckai")
const selectors = selectorMap(site)

// mode: "complete" answers normally; "stall" keeps Stop up forever
// with heading + message-actions but no assistant element;
// "stall-detached" drops Stop with still no assistant element;
// "ask-dead" never enables Ask after fill.
function duckProbeHtml(mode) {
  const enabled = ["GPT-6 Luna", "Claude Haiku 5.5", "GPT-5.4 mini", "gpt-oss 120B", "Gemma 4 31B", "Mistral Small 4"]
  // Two disabled rows share one visible name (tier variants): picker
  // completeness is by row identity, never by distinct visible text.
  const disabled = ["GPT-6 Pro", "GPT-6 Pro", "Claude Opus Plus", "GPT-6 Pro Max"]
  const radios = [
    ...enabled.map((name, i) =>
      `<button role="menuitemradio" data-testid="model-${i}" aria-checked="${i === 0}" aria-setsize="10" aria-posinset="${i + 1}">${name}</button>`),
    ...disabled.map((name, i) =>
      `<button role="menuitemradio" data-testid="locked-${i}" aria-checked="false" aria-setsize="10" aria-posinset="${enabled.length + i + 1}" disabled>${name}</button>`)
  ].join("")
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button type="button">New Chat</button>
  <section id="answers"></section>
  <form method="post" data-chat-footer="true">
    <textarea name="user-prompt" placeholder="Ask anything privately"></textarea>
    <button type="button">Tools</button>
    <button type="button" data-testid="model-picker-button" aria-expanded="false">6 Luna</button>
    <button type="submit" aria-label="Ask" disabled></button>
  </form>
  <div id="menu" hidden style="height:60px;overflow-y:auto">
    ${radios}
    <button role="menuitem">Try for free</button>
  </div>
  <button aria-label="Stop generating" hidden>Stop</button>
  <script>
  window.__sent = 0; window.__toolsClicked = 0; window.__tryClicked = 0;
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const ask = document.querySelector('button[aria-label="Ask"]');
  const trigger = document.querySelector('[data-testid="model-picker-button"]');
  const menu = document.getElementById('menu');
  const busy = document.querySelector('button[aria-label="Stop generating"]');
  document.querySelectorAll('button').forEach((b) => {
    if (b.textContent === 'Tools') b.onclick = () => { window.__toolsClicked++; };
    if (b.textContent === 'Try for free') b.onclick = () => { window.__tryClicked++; };
  });
  trigger.onclick = () => { menu.hidden = !menu.hidden;
    trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); }
  });
  prompt.addEventListener('input', () => {
    if (${JSON.stringify(mode)} !== 'ask-dead') ask.disabled = !prompt.value.trim();
  });
  document.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault(); window.__sent++;
    prompt.value = ''; ask.disabled = true;
    busy.hidden = false;
    const turn = document.createElement('div');
    if (${JSON.stringify(mode)} === 'complete') {
      turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
        '<div><div class="space-y-4 whitespace-normal"><p>OK</p></div></div>' +
        '<div data-message-actions="true"></div>';
      document.getElementById('answers').append(turn);
      setTimeout(() => { busy.hidden = true; }, 1200);
    } else {
      // Probe stall shape: heading + action row render, the assistant
      // container never does, Stop never detaches (or detaches with
      // still no answer in the detached variant).
      turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
        '<div data-message-actions="true"></div>';
      document.getElementById('answers').append(turn);
      if (${JSON.stringify(mode)} === 'stall-detached')
        setTimeout(() => { busy.hidden = true; }, 1200);
    }
  });
  </script>`
}

async function fixture(mode) {
  const context = await browser.newContext()
  await context.route("**/*", (route) =>
    route.request().url() === site.url
      ? route.fulfill({ contentType: "text/html", body: duckProbeHtml(mode) })
      : route.abort())
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page }
}

test("duck drift: disabled Ask empty, no Send button, picker excludes Try for free and disabled rows, Ask dispatches after fill", async () => {
  const { context, page } = await fixture("complete")
  try {
    // Probe shape before typing: map send selector matches nothing,
    // Ask is present but disabled. Readiness/discovery must not
    // require an enabled (or Send-labelled) control in this state.
    assert.equal(await page.locator(selectors.send).count(), 0)
    assert.equal(await page.locator('button[aria-label="Ask"]').isEnabled(), false)
    await assertReady(page, site, selectors)
    const models = await discoverModels(page, site, selectors)
    assert.deepEqual([...models.values()].map((model) => model.name),
      ["GPT-6 Luna", "Claude Haiku 5.5", "GPT-5.4 mini", "gpt-oss 120B", "Gemma 4 31B", "Mistral Small 4"],
      "exactly the 6 enabled radios; Try for free and disabled Plus/Pro rows never listed")
    // All 10 radios were already rendered (aria-setsize=10): discovery
    // must not scroll the picker hunting for rows the enabled-only
    // filter removed.
    assert.equal(await page.evaluate(() => document.getElementById("menu").scrollTop), 0)
    assert.equal(await page.evaluate(() => window.__tryClicked), 0)

    const text = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000, turnTimeoutMs: 60_000 })
    assert.equal(text, "OK")
    assert.equal(await page.evaluate(() => window.__sent), 1, "exactly one dispatch via Ask")
    assert.equal(await page.evaluate(() => window.__toolsClicked), 0)
    assert.equal(await page.locator(selectors.send).count(), 0, "Send label never appeared")
  } finally { await context.close() }
})

test("duck drift: Ask that never enables after fill fails SEND_DISABLED with zero dispatch", async () => {
  const { context, page } = await fixture("ask-dead")
  try {
    await assert.rejects(
      sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000, turnTimeoutMs: 60_000 }),
      /BROWSER_SEND_DISABLED/)
    assert.equal(await page.evaluate(() => window.__sent), 0, "disabled Ask never clicked, no Enter bypass")
  } finally { await context.close() }
})

test("duck stall: Stop never detaches, assistant n=0, message-actions present -> precise bounded timeout, one dispatch, never false success", async () => {
  const { context, page } = await fixture("stall")
  try {
    const started = Date.now()
    const error = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 3_000, turnTimeoutMs: 60_000 })
      .then(() => null, (caught) => caught)
    const elapsed = Date.now() - started
    assert.ok(error, "stalled turn must fail, never complete on heading/message-actions")
    assert.match(error.message, /^BROWSER_RESPONSE_TIMEOUT/)
    // Precise shape, not a bare timeout: busy/Stop state, answer
    // count vs expected, bound, and no-replay wording. No page text.
    assert.match(error.message, /Stop|busy/i)
    assert.match(error.message, /no new answer/i)
    assert.match(error.message, /ans=0/)
    assert.match(error.message, /no retry was sent/)
    assert.ok(!error.message.includes("Duck.ai said"), "diagnostic carries no page text")
    assert.equal(error.innerStage, "generation-stall")
    assert.deepEqual(
      { busy: error.stallDetail?.busy, answers: error.stallDetail?.answers, expectedAnswers: error.stallDetail?.expectedAnswers },
      { busy: true, answers: 0, expectedAnswers: 0 })
    assert.ok(elapsed >= 2_900 && elapsed < 9_000, `bounded by timeoutMs, elapsed=${elapsed}`)
    assert.equal(await page.evaluate(() => window.__sent), 1, "uncertain turn dispatched exactly once, never replayed")
    assert.equal(await page.locator("div[data-message-actions]").count(), 1)
    assert.equal(await page.locator(selectors.assistant).count(), 0)
  } finally { await context.close() }
})

test("duck stall: Stop detaches but assistant stays n=0 -> message-actions never treated as done", async () => {
  const { context, page } = await fixture("stall-detached")
  try {
    const error = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 3_000, turnTimeoutMs: 60_000 })
      .then(() => null, (caught) => caught)
    assert.ok(error, "detached Stop + action row without an answer element is not completion")
    assert.match(error.message, /^BROWSER_RESPONSE_TIMEOUT/)
    assert.match(error.message, /no new answer/i)
    assert.match(error.message, /ans=0/)
    assert.equal(error.stallDetail?.busy, false)
    assert.equal(error.stallDetail?.sawBusy, true)
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})
