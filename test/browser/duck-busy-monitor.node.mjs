// Duck.ai busy-detection + bug-monitor fixtures (live shape
// 2026-12-20: ans=0 busy=1 err=0, btns=private|Submit|Tools|
// Reasoning_mode|Dictate|Add_files... with NO Stop label among the
// composer-nearest buttons). A Stop control parked with opacity:0 is
// Playwright-"visible" and enabled, so busy detection counted it
// while the structural sniffer (opacity-aware) excluded it from
// btns — busy=1 with no visible Stop. These LOCAL fixtures prove:
// opacity-parked Stop is not generation, a plain Stop is, the
// snapshot busy count agrees with busy detection, and the monitor
// records the stall precisely. No live dispatch, no network.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import {
  hasActiveGeneration, captureStructuralSnapshot, compactSnifferDetail, sendChat
} from "../../src/browser/ui.mjs"
import { createTurnEventRecorder } from "../../src/browser/bug-monitor.mjs"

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

// mode: "parked-opacity" answer lands, Stop fades to opacity:0 (never
// display:none/disabled); "parked-ancestor" same via ancestor opacity;
// "stall" Stop stays plain-visible, no answer element (live shape);
// "complete" Stop detaches normally.
function duckHtml(mode) {
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button type="button">New Chat</button>
  <section id="answers"></section>
  <form method="post" data-chat-footer="true">
    <textarea name="user-prompt" placeholder="Ask anything privately"></textarea>
    <button type="button" aria-label="Add files or website content">+</button>
    <button type="button">Tools</button>
    <button type="button" aria-label="Reasoning mode">Reasoning</button>
    <button type="button" data-testid="model-picker-button" aria-expanded="false">6 Luna</button>
    <button type="button" aria-label="Dictate">mic</button>
    <button type="submit" aria-label="Submit" disabled>Ask</button>
  </form>
  <div id="stop-wrap"><button aria-label="Stop generating" hidden>Stop</button></div>
  <script>
  window.__sent = 0;
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const submit = document.querySelector('button[aria-label="Submit"]');
  const stop = document.querySelector('button[aria-label="Stop generating"]');
  const wrap = document.getElementById('stop-wrap');
  prompt.addEventListener('input', () => { submit.disabled = !prompt.value.trim(); });
  document.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault(); window.__sent++;
    prompt.value = ''; submit.disabled = true;
    stop.hidden = false;
    const mode = ${JSON.stringify(mode)};
    if (mode === 'stall') {
      // 2026-12-19 probe shape: heading + message-actions render,
      // assistant container never does, Stop stays visible.
      const turn = document.createElement('div');
      turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
        '<div data-message-actions="true"><button type="button">Copy</button></div>';
      document.getElementById('answers').append(turn);
      return;
    }
    setTimeout(() => {
      const turn = document.createElement('div');
      turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
        '<div><div class="space-y-4 whitespace-normal"><p>OK</p></div></div>' +
        '<div data-message-actions="true"></div>';
      document.getElementById('answers').append(turn);
      if (mode === 'parked-opacity') stop.style.opacity = '0';
      else if (mode === 'parked-ancestor') wrap.style.opacity = '0';
      else stop.hidden = true;
    }, 1200);
  });
  </script>`
}

async function fixture(mode) {
  const context = await browser.newContext()
  await context.route("**/*", (route) =>
    route.request().url() === site.url
      ? route.fulfill({ contentType: "text/html", body: duckHtml(mode) })
      : route.abort())
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page }
}

test("duck busy: opacity-parked Stop (self or ancestor) is not active generation", async () => {
  for (const mode of ["parked-opacity", "parked-ancestor"]) {
    const { context, page } = await fixture(mode)
    try {
      const text = await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 10_000, turnTimeoutMs: 60_000 })
      assert.equal(text, "OK", `${mode}: landed answer completes once Stop parks`)
      assert.equal(await page.evaluate(() => window.__sent), 1)
      assert.equal(await hasActiveGeneration(page, selectors.busy), false,
        `${mode}: opacity-0 Stop must not read as busy`)
      const snapshot = await captureStructuralSnapshot(page, selectors, { stage: "probe" })
      assert.equal(snapshot.counts.busy, 0,
        `${mode}: snapshot busy count agrees with busy detection`)
      assert.match(compactSnifferDetail(snapshot), /busy=0/)
    } finally { await context.close() }
  }
})

test("duck busy: plain-visible Stop stall records precise monitor events + fingerprint", async () => {
  const { context, page } = await fixture("stall")
  try {
    const events = []
    const recorder = createTurnEventRecorder({
      site: "duckai", modelId: "ui2-fb7851cfcc04b6ed3625d7cd396a3671",
      sink: (event) => events.push(event)
    })
    const error = await sendChat(page, site, selectors, {
      prompt: "SECRET-PROMPT-TEXT", timeoutMs: 3000, turnTimeoutMs: 60_000, eventHeartbeatMs: 700,
      onEvent: recorder.record
    }).then(() => null, (caught) => caught)
    await recorder.flush()
    assert.match(error.message, /^BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(await page.evaluate(() => window.__sent), 1, "exactly one dispatch")
    assert.equal(await hasActiveGeneration(page, selectors.busy), true)
    // Canonical bug-monitor shape (ec7f7d4): the turn step is the
    // event stage, stall detail lives under detail.*, the busy count
    // is counts.busyCount and the page fingerprint under page.* —
    // the same shape duck-turn-events / duck-stall-diagnosis assert.
    const steps = events.map((e) => e.stage)
    assert.ok(steps.includes("dispatch"), steps.join(","))
    assert.ok(steps.includes("busy-seen"), steps.join(","))
    assert.ok(steps.includes("wait-heartbeat"), steps.join(","))
    const stall = events.at(-1)
    assert.equal(stall.stage, "stall-timeout")
    assert.equal(stall.outcome, "uncertain")
    assert.equal(stall.error.code, "BROWSER_RESPONSE_TIMEOUT")
    assert.equal(stall.detail.stallShape, "busy-no-answer")
    // Heading + actions rendered, assistant never did, and no chat
    // POST was observed: the pre-token placeholder diagnosis.
    assert.equal(stall.detail.diagnosis, "heading-only")
    assert.equal(stall.detail.busy, true)
    assert.equal(stall.detail.sawBusy, true)
    assert.deepEqual(stall.counts,
      { ans: 0, busyCount: 1, err: 0, expected: 0, heading: 1, actions: 1,
        chatRequests: 0, chatPosts: 0, chatRefusals: 0, chatFailed: 0,
        ansTextLen: 0, dispatchCount: 1 })
    assert.match(stall.page.fingerprint, /^[0-9a-f]{64}$/)
    assert.ok(stall.detail.buttons.includes("Submit"), stall.detail.buttons.join("|"))
    assert.ok(stall.detail.buttons.includes("Stop generating"), stall.detail.buttons.join("|"))
    assert.ok(!JSON.stringify(events).includes("SECRET-PROMPT-TEXT"))
  } finally { await context.close() }
})
