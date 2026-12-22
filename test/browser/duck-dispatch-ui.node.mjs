// Duck.ai UI dispatch fixtures (audit 2026-12-21): production Duck
// selectors on a LOCAL page only — no live dispatch, no CAPTCHA
// handling, no network. Covers the send-resolution shapes that
// filled the composer and then silently never dispatched, the
// pre-submit notDispatched boundary the runtime checkpoint relies
// on, and selectModel checked-radio proof.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { selectModel, sendChat } from "../../src/browser/ui.mjs"

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.MULTIVERSE_TEST_CHROMIUM ? { executablePath: process.env.MULTIVERSE_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"]
  })
})
after(async () => { await browser?.close() })

const site = siteById("duckai")
const selectors = selectorMap(site)

// One Duck-shaped page: composer textarea[name="user-prompt"], model
// picker trigger + menuitemradio rows, Stop, and a caller-supplied
// send row. Submit appends the production assistant shape and
// clears the composer, like the completed live turn.
function duckHtml(sendRow, script = "") {
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button type="button">New Chat</button>
  <section id="answers"></section>
  <form data-chat-footer="true">
    <textarea name="user-prompt" placeholder="Ask anything privately" style="width:500px;height:60px"></textarea>
    <button type="button">Tools</button>
    <button type="button" data-testid="model-picker-button" aria-expanded="false">6 Luna</button>
    ${sendRow}
  </form>
  <div id="menu" hidden>
    <button role="menuitemradio" data-testid="model-0" aria-checked="true">GPT-6 Luna</button>
    <button role="menuitemradio" data-testid="model-1" aria-checked="false">GPT-5.4 mini</button>
  </div>
  <button aria-label="Stop generating" hidden>Stop</button>
  <script>
  window.__sent = 0; window.__enters = 0;
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const trigger = document.querySelector('[data-testid="model-picker-button"]');
  const menu = document.getElementById('menu');
  const busy = document.querySelector('button[aria-label="Stop generating"]');
  trigger.onclick = () => { menu.hidden = !menu.hidden;
    trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  menu.querySelectorAll('[role="menuitemradio"]').forEach((row) => {
    row.onclick = () => {
      menu.querySelectorAll('[role="menuitemradio"]')
        .forEach((other) => other.setAttribute('aria-checked', String(other === row)));
      trigger.textContent = row.textContent;
    };
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') window.__enters++;
    if (e.key === 'Escape') { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); }
  });
  document.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault(); window.__sent++;
    prompt.value = ''; busy.hidden = false;
    const turn = document.createElement('div');
    turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
      '<div><div class="space-y-4 whitespace-normal"><p>OK</p></div></div>' +
      '<div data-message-actions="true"></div>';
    document.getElementById('answers').append(turn);
    setTimeout(() => { busy.hidden = true; }, 300);
  });
  ${script}
  </script>`
}

async function fixture(sendRow, script) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } })
  await context.route("**/*", (route) =>
    route.request().url() === site.url
      ? route.fulfill({ contentType: "text/html", body: duckHtml(sendRow, script) })
      : route.abort())
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page }
}

test("duck dispatch: disabled map Send clone does not shadow enabled Ask", async () => {
  // Label-drift duplicate shape: the map selector matches a disabled
  // "Send" while the enabled drift-labelled "Ask" submit sits beside
  // the same composer. Resolution used to return the dead tier-0
  // control, wait out the enable window and fail SEND_DISABLED with
  // a working Send on screen.
  const { context, page } = await fixture(
    `<button type="button" aria-label="Send" disabled style="width:40px;height:40px"></button>
     <button type="submit" aria-label="Ask" style="width:40px;height:40px"></button>`)
  try {
    const text = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000 })
    assert.equal(text, "OK")
    assert.equal(await page.evaluate(() => window.__sent), 1, "exactly one dispatch via Ask")
    assert.equal(await page.evaluate(() => window.__enters), 0, "no Enter gesture")
  } finally { await context.close() }
})

test("duck dispatch: Ask below the fold resolves and the click scrolls to it", async () => {
  // A lone near-composer Send with zero viewport intersection used
  // to read as missing (BROWSER_LAYOUT_CHANGED: send) even though
  // the click scrolls it into view, as with a below-fold composer.
  const { context, page } = await fixture(
    `<div style="height:900px"></div>
     <button type="submit" aria-label="Ask" style="width:40px;height:40px"></button>`)
  try {
    const text = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000 })
    assert.equal(text, "OK")
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})

test("duck dispatch: final-gate failure after beforeSubmit is tagged notDispatched", async () => {
  // The runtime stamps the durable checkpoint dispatch-pending in
  // beforeSubmit, then sendChat re-proves the final gate. A failure
  // there dispatched nothing, and the notDispatched tag is what
  // lets the runtime normalize the checkpoint instead of refusing
  // every later turn as uncertain.
  const { context, page } = await fixture(
    `<button type="submit" aria-label="Ask" style="width:40px;height:40px"></button>`)
  try {
    let stamped = false, submitted = false
    const error = await sendChat(page, site, selectors, {
      prompt: "hi", timeoutMs: 10_000,
      beforeSubmit: async () => {
        stamped = true
        await page.evaluate(() => {
          document.querySelector('button[aria-label="Ask"]').disabled = true
        })
      },
      onSubmit: () => { submitted = true }
    }).then(() => null, (caught) => caught)
    assert.match(error.message, /^BROWSER_SEND_DISABLED/)
    assert.equal(error.notDispatched, true)
    assert.equal(stamped, true)
    assert.equal(submitted, false, "onSubmit never fired")
    assert.equal(await page.evaluate(() => window.__sent), 0)
    assert.equal(await page.evaluate(() => window.__enters), 0, "no Enter bypass")
  } finally { await context.close() }
})

test("duck dispatch: missing send control is a precise notDispatched layout error", async () => {
  const { context, page } = await fixture(
    `<button type="button" aria-label="Start voice chat" style="width:40px;height:40px"></button>`)
  try {
    const error = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000 })
      .then(() => null, (caught) => caught)
    assert.match(error.message, /^BROWSER_LAYOUT_CHANGED: send send control is missing/)
    assert.equal(error.notDispatched, true)
    assert.equal(await page.evaluate(() => window.__sent), 0)
  } finally { await context.close() }
})

test("duck dispatch: delivered click with no evidence stays uncertain, never notDispatched, no Enter", async () => {
  // Boundary guard for the tag above: once the click is delivered,
  // absence of evidence is uncertainty, not proof of non-dispatch.
  const { context, page } = await fixture(
    `<button type="button" aria-label="Ask" style="width:40px;height:40px"></button>`)
  try {
    const error = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 3_000 })
      .then(() => null, (caught) => caught)
    assert.match(error.message, /^BROWSER_TURN_UNCERTAIN/)
    assert.equal(error.notDispatched, undefined)
    assert.equal(await page.evaluate(() => window.__sent), 0)
    assert.equal(await page.evaluate(() => window.__enters), 0, "Enter never follows a delivered click")
    assert.equal(await page.locator(selectors.composer).inputValue(), "hi",
      "exact draft still present")
  } finally { await context.close() }
})

test("duck selectModel: checked-radio proof selects, dismisses, dispatches nothing", async () => {
  const { context, page } = await fixture(
    `<button type="submit" aria-label="Ask" disabled style="width:40px;height:40px"></button>`)
  try {
    await selectModel(page, selectors, { value: "model-1", name: "GPT-5.4 mini" })
    assert.equal(await page.evaluate(() =>
      document.querySelector('[data-testid="model-1"]').getAttribute("aria-checked")), "true")
    assert.equal(await page.evaluate(() =>
      document.querySelector('[data-testid="model-0"]').getAttribute("aria-checked")), "false")
    assert.equal(await page.evaluate(() => document.getElementById("menu").hidden), true,
      "picker dismissed after verification")
    assert.equal(await page.evaluate(() => window.__sent), 0, "selection never sends")
    // Preserve-check against a different model is an exact conflict,
    // never a silent switch back.
    await assert.rejects(
      selectModel(page, selectors, { value: "model-0", name: "GPT-6 Luna" },
        { preserveCurrent: true }),
      /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(await page.evaluate(() =>
      document.querySelector('[data-testid="model-1"]').getAttribute("aria-checked")), "true",
      "conflict left the selected model untouched")
  } finally { await context.close() }
})
