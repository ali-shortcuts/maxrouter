// Duck stall diagnosis fixtures (live shape 2026-12-20, GPT-6 Luna,
// Fast mode): dispatch evidenced in <1 s, heading=1, ans=0,
// actions=0, Stop generating present for the full 120 s bound; the
// persisted chat afterwards held only the user turn. DOM counts alone
// cannot separate (a) site HTTP refusal of the chat POST (Duck 418
// token refusal / 429 / 403), (b) a 200 stream that never yields a
// token, (c) no chat request observed at all. These LOCAL fixtures
// prove the turn observer records chat-POST status/counts, the
// Fast/Reasoning mode and heading/actions/partial-length in the bug
// monitor (statuses/counts/enums only, never URL/query/headers/body),
// fails precise and early only on REPEATED refusal with no later
// success, and never breaks the single-418 token-refresh recovery.
// No live dispatch, no external network.
import { before, after, test } from "node:test"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { siteById, selectorMap } from "../../src/browser/sites.mjs"
import { sendChat } from "../../src/browser/ui.mjs"
import {
  createTurnEventRecorder, sanitizeTurnEvent
} from "../../src/browser/bug-monitor.mjs"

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
const MODEL_ID = "ui2-fb7851cfcc04b6ed3625d7cd396a3671"

// mode: "refuse418" chat POST always 418, client retries 3x, heading
// only, Stop stays; "stream-hang" chat POST 200 never finishes,
// heading only; "recover418" first chat POST 418, retry 200, answer
// lands and Stop detaches.
function duckHtml(mode) {
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button type="button">New Chat</button>
  <section id="answers"></section>
  <form method="post" data-chat-footer="true">
    <textarea name="user-prompt" placeholder="Ask anything privately"></textarea>
    <button type="button" data-testid="duckai-attach-button" aria-label="Add files or website content">+</button>
    <button type="button" data-testid="duckai-tools-button">Tools</button>
    <button type="button" data-testid="duckai-reasoning-button" aria-label="Reasoning mode">Fast</button>
    <button type="button" data-testid="model-picker-button" aria-expanded="false">6 Luna</button>
    <button type="button" aria-label="Dictate">mic</button>
    <button type="submit" aria-label="Submit" disabled>Ask</button>
  </form>
  <button aria-label="Stop generating" hidden>Stop</button>
  <script>
  window.__sent = 0;
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const submit = document.querySelector('button[aria-label="Submit"]');
  const stop = document.querySelector('button[aria-label="Stop generating"]');
  prompt.addEventListener('input', () => { submit.disabled = !prompt.value.trim(); });
  document.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault(); window.__sent++;
    prompt.value = ''; submit.disabled = true;
    stop.hidden = false;
    const turn = document.createElement('div');
    turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>';
    document.getElementById('answers').append(turn);
    const mode = ${JSON.stringify(mode)};
    const post = () => fetch('/duckchat/v1/chat?secret=SECRET-QUERY', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'SECRET-PROMPT-TEXT' })
    }).catch(() => null);
    if (mode === 'refuse418') { for (let i = 0; i < 3; i++) await post(); return; }
    if (mode === 'stream-hang') { post(); return; }
    const first = await post();
    if (first && first.status === 418) await post();
    const done = document.createElement('div');
    done.innerHTML = '<div><div class="space-y-4 whitespace-normal"><p>OK</p></div></div>' +
      '<div data-message-actions="true"></div>';
    turn.append(done);
    stop.hidden = true;
  });
  </script>`
}

async function fixture(mode) {
  const context = await browser.newContext()
  let chatPosts = 0
  await context.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.url() === site.url)
      return route.fulfill({ contentType: "text/html", body: duckHtml(mode) })
    if (url.pathname === "/duckchat/v1/chat" && request.method() === "POST") {
      chatPosts++
      if (mode === "refuse418")
        return route.fulfill({ status: 418, contentType: "text/plain", body: "SECRET-BODY" })
      if (mode === "stream-hang") {
        await new Promise((resolve) => setTimeout(resolve, 8_000))
        return route.fulfill({ status: 200, body: "" }).catch(() => {})
      }
      return route.fulfill({
        status: chatPosts === 1 ? 418 : 200,
        contentType: "text/plain", body: "SECRET-BODY"
      })
    }
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page, posts: () => chatPosts }
}

function recorder(events) {
  return createTurnEventRecorder({
    site: "duckai", modelId: MODEL_ID, sink: (event) => events.push(event)
  })
}

test("duck diagnosis: repeated 418 chat refusal fails precise early, recorded without secrets", async () => {
  const { context, page, posts } = await fixture("refuse418")
  try {
    const events = []
    const rec = recorder(events)
    const started = Date.now()
    const error = await sendChat(page, site, selectors, {
      prompt: "SECRET-PROMPT-TEXT", timeoutMs: 30_000, eventHeartbeatMs: 700,
      onEvent: rec.record
    }).then(() => null, (caught) => caught)
    await rec.flush()
    const elapsed = Date.now() - started
    assert.match(error.message, /^BROWSER_SITE_ERROR/)
    assert.match(error.message, /418/)
    assert.ok(elapsed < 15_000, `early precise failure, not the 30s bound (${elapsed}ms)`)
    assert.equal(await page.evaluate(() => window.__sent), 1, "exactly one dispatch")
    assert.equal(posts(), 3)
    const terminal = events.at(-1)
    assert.equal(terminal.detail.diagnosis, "site-http-refusal")
    assert.equal(terminal.detail.httpStatus, 418)
    assert.equal(terminal.detail.mode, "fast")
    assert.equal(terminal.counts.chatPosts, 3)
    assert.equal(terminal.counts.chatRefusals, 3)
    assert.equal(terminal.counts.heading, 1)
    assert.equal(terminal.counts.actions, 0)
    const text = JSON.stringify(events)
    for (const secret of ["SECRET", "duckchat", "secret="])
      assert.ok(!text.includes(secret), `monitor must not contain ${secret}`)
  } finally { await context.close() }
})

test("duck diagnosis: chat POST pending with no token stalls as stream-no-token, heading-only", async () => {
  const { context, page } = await fixture("stream-hang")
  try {
    const events = []
    const rec = recorder(events)
    const error = await sendChat(page, site, selectors, {
      prompt: "SECRET-PROMPT-TEXT", timeoutMs: 3_500, eventHeartbeatMs: 700,
      onEvent: rec.record
    }).then(() => null, (caught) => caught)
    await rec.flush()
    assert.match(error.message, /^BROWSER_RESPONSE_TIMEOUT/)
    const stall = events.at(-1)
    assert.equal(stall.stage, "stall-timeout")
    assert.equal(stall.detail.stallShape, "busy-no-answer")
    assert.equal(stall.detail.diagnosis, "stream-no-token")
    // Response headers never arrived: request dispatched, no status.
    assert.equal(stall.detail.httpStatus, undefined)
    assert.equal(stall.detail.mode, "fast")
    assert.equal(stall.counts.chatRequests, 1)
    assert.equal(stall.counts.chatPosts, 0)
    assert.equal(stall.counts.chatRefusals, 0)
    assert.equal(stall.counts.heading, 1)
    assert.equal(stall.counts.actions, 0)
    assert.equal(stall.counts.ansTextLen, 0)
    const heartbeat = events.find((e) => e.stage === "wait-heartbeat")
    assert.equal(heartbeat.counts.heading, 1)
    assert.equal(heartbeat.detail.diagnosis, "stream-no-token")
    assert.ok(!JSON.stringify(events).includes("SECRET"))
  } finally { await context.close() }
})

test("duck diagnosis: single 418 then successful retry still completes (token refresh)", async () => {
  const { context, page, posts } = await fixture("recover418")
  try {
    const events = []
    const rec = recorder(events)
    const text = await sendChat(page, site, selectors, {
      prompt: "hi", timeoutMs: 15_000, eventHeartbeatMs: 700,
      onEvent: rec.record
    })
    await rec.flush()
    assert.equal(text, "OK")
    assert.equal(posts(), 2)
    const completion = events.at(-1)
    assert.equal(completion.stage, "completion")
    assert.equal(completion.counts.chatPosts, 2)
    assert.equal(completion.counts.chatRefusals, 1)
    assert.equal(completion.detail.httpStatus, 200)
    assert.equal(completion.detail.mode, "fast")
  } finally { await context.close() }
})

test("duck diagnosis: sanitizer allowlists diagnosis fields, drops hostile extras", () => {
  const event = sanitizeTurnEvent({
    site: "duckai", step: "stall-timeout", outcome: "uncertain",
    errorClass: "BROWSER_RESPONSE_TIMEOUT", stallShape: "busy-no-answer",
    diagnosis: "stream-no-token", httpStatus: 200, mode: "fast",
    counts: { ans: 0, busy: 1, heading: 1, actions: 0, ansTextLen: 0,
      chatPosts: 1, chatRefusals: 0, prompt: "SECRET" },
    url: "https://duck.ai/?chatID=SECRET", prompt: "SECRET-PROMPT"
  })
  assert.equal(event.detail.diagnosis, "stream-no-token")
  assert.equal(event.detail.httpStatus, 200)
  assert.equal(event.detail.mode, "fast")
  assert.equal(event.counts.chatPosts, 1)
  assert.equal(event.counts.ansTextLen, 0)
  assert.ok(!JSON.stringify(event).includes("SECRET"))
  const hostile = sanitizeTurnEvent({
    site: "duckai", step: "stall-timeout",
    diagnosis: "SECRET-DIAGNOSIS", mode: "SECRET-MODE", httpStatus: 9999
  })
  assert.equal(hostile.detail.diagnosis, undefined)
  assert.equal(hostile.detail.mode, undefined)
  assert.equal(hostile.detail.httpStatus, undefined)
})

test("duck diagnosis: hundreds of generated observer/sanitizer iterations stay allowlisted", async () => {
  const { diagnoseTurn, normalizeTurnModeLabel } =
    await import("../../src/browser/ui.mjs")
  const diagnoses = new Set(["site-http-refusal", "stream-no-token",
    "chat-request-failed", "no-chat-request", "heading-only",
    "answer-partial", "unknown"])
  let iterations = 0
  for (const requests of [0, 1, 2, 5])
  for (const posts of [0, 1, 2, 5])
  for (const refusals of [0, 1, 3])
  for (const failed of [0, 1])
  for (const ok of [0, 1])
  for (const ans of [0, 1, 2])
  for (const heading of [null, 0, 1])
  for (const ansTextLen of [0, 7]) {
    iterations++
    const diagnosis = diagnoseTurn({
      net: { requests, posts, refusals, failed, ok },
      ans, expected: 0, heading, ansTextLen })
    assert.ok(diagnoses.has(diagnosis), diagnosis)
    if (ans > 0 && ansTextLen > 0) assert.equal(diagnosis, "answer-partial")
    if (refusals > 0 && ok === 0 && !(ans > 0 && ansTextLen > 0))
      assert.equal(diagnosis, "site-http-refusal")
    const event = sanitizeTurnEvent({
      site: "duckai", step: "wait-heartbeat", diagnosis,
      mode: ["fast", "reasoning", "thinking", "other", "SECRET"][iterations % 5],
      httpStatus: [200, 403, 418, 429, 500, 9999][iterations % 6],
      counts: { ans, heading: heading ?? 0, ansTextLen,
        chatRequests: requests, chatPosts: posts,
        chatRefusals: refusals, chatFailed: failed },
      prompt: "SECRET-PROMPT", url: "https://duck.ai/?chatID=SECRET"
    })
    assert.ok(!JSON.stringify(event).includes("SECRET"))
    assert.equal(event.detail.diagnosis, diagnosis)
  }
  assert.ok(iterations >= 500, `${iterations} iterations`)
  for (const [label, mode] of [["Fast", "fast"], ["⚡ Fast", "fast"],
    ["Reasoning", "reasoning"], ["Think deeply", "thinking"],
    ["", null], [null, null], ["Auto", "other"]])
    assert.equal(normalizeTurnModeLabel(label), mode, label)
})
