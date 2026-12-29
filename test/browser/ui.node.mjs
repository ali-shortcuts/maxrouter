// Real Chromium tests against a LOCAL fixture, not a live-provider claim.
// Set MAXROUTER_TEST_CHROMIUM to a browser executable or install with
// npx playwright-core install chromium. No Google account is used here.
import { uiShard } from "./ui-shard.mjs"
import { before, after, test as nodeTest } from "node:test"
// CI shards this long file by registration order across runners
// (MAXROUTER_UI_SHARD=i/N, validated in ui-shard.mjs); unset runs
// every test locally.
let uiTestIndex = 0
const test = (name, ...args) => {
  const index = uiTestIndex++
  if (uiShard && index % Number(uiShard[2]) !== Number(uiShard[1]) - 1) return
  return nodeTest(name, ...args)
}
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { inspectOneGuestTurn, summarizeGuestDOM, CANDIDATE_SELECTOR } from "../../scripts/review-guest-dom.mjs"
import { publicControlMetadata, reviewPublicNavigation } from "../../scripts/review-public-ui.mjs"
import { controlMetadata, ACTION_LABELS, CONTROL_SELECTOR, captureControls } from "../../bin/inspect-controls.mjs"
import { BrowserRuntime, GEMMA_HYDRATION_SETTLE_MS } from "../../src/browser/runtime.mjs"
import { siteById } from "../../src/browser/sites.mjs"
import { optionsForSite } from "../../src/browser/config.mjs"
import { newProfileId, profilePath } from "../../src/browser/profiles.mjs"
import { mkdtemp, rm, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { clickUIControl, assertReady, freshChat, discoverModels, discoverUIModels, probePickerWindow, sendChat, selectModel, attachLayoutDiagnostics, compactSnifferDetail, usableVisible, hasActiveGeneration, hasGemmaGuestQuotaGate, hasGemmaQuotaGate, inspectTurnState } from "../../src/browser/ui.mjs"
import { ARENA_SECTIONS, ArenaSectionSwitcher, createArenaSwitcherFixtureDom } from "../../src/browser/arena-switcher.mjs"
// Sniffer diagnostics log must never write into the real profile root
// during fixture runs.
process.env.MAXROUTER_BROWSER_DIR ||= join(tmpdir(), "oma-ui-node-diagnostics")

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
const selectors = {
  composer: "#prompt", send: "#send", newChat: "#new", assistant: ".answer",
  busy: "#busy", error: "#error", modelSelect: "#models"
}
const g4fSelectors = { ...selectors, providerSelect: "#provider" }
const helperUrl = (runtime) => [...runtime.helpers][0].url
function html({ neverDone = false, siteError = false, ambiguous = false, resetModelOnSelect = false, resetModelOnInput = false, resetModelOnFollowup = false, asyncNewChatMs = 0, generationMs = 350, customPicker = false, conversationLayout = false, newChatAfterAnswer = null, newChatHiddenAlways = false, brokenNewChat = false, preExistingAnswers = 0, narrowSend = false, dupComposer = false, dupSend = false, narrowAfterFirstSend = false, dupNewChat = false, modelCount = 0, challengeOnDispatch = 0, challengeSolveMs = 0, badgeAlways = false, sendNoop = false, sendDead = false, slowDispatchMs = 0, badgeOnDispatch = 0, slowModelIndex = -1, slowGenerationMs = 0, duckSendLabel = false, duckProduction = false, lunaMs = 300, otherMs = 300, duckPushback = "none" } = {}) {
  if (duckProduction) return duckProductionHtml({ lunaMs, otherMs, duckPushback })
  if (customPicker) return customPickerHtml({ asyncNewChatMs, generationMs, conversationLayout, newChatAfterAnswer, newChatHiddenAlways, narrowSend, dupComposer, dupSend, narrowAfterFirstSend, dupNewChat, challengeOnDispatch, challengeSolveMs, badgeAlways, sendNoop, sendDead, slowDispatchMs, badgeOnDispatch, slowModelIndex, slowGenerationMs, duckSendLabel, resetModelOnInput })
  return `<!doctype html><meta charset="utf-8">
  <button id="new">New Chat</button><textarea id="prompt"></textarea><button id="send">Send</button>
  <select id="provider"><option value="fixture-provider" selected>Fixture provider</option></select><select id="models">${modelCount ? Array.from({ length: modelCount }, (_, i) => `<option value="value-${i}">Fixture model ${i}</option>`).join("") : '<option value="a">Model A</option><option value="b">Model B</option><option value="paid" disabled>Locked model</option>'}</select>
  <div id="busy" hidden>Generating</div><div id="error" hidden>Error</div><section id="answers">${'<div class="answer">Old restored history</div>'.repeat(preExistingAnswers)}</section>
  <script>
  document.getElementById('new').onclick=()=>{ if (${brokenNewChat}) return;
    const clear=()=>{ document.getElementById('answers').replaceChildren(); document.getElementById('prompt').value=''; };
    // Async SPA transition: from a rendered chat, the empty chat renders
    // only after a delay; from an already-empty chat it is a no-op.
    if (${asyncNewChatMs} > 0 && document.querySelectorAll('.answer').length) setTimeout(clear, ${asyncNewChatMs}); else clear();
  };
  if (${resetModelOnSelect}) document.getElementById('models').onchange=()=>{document.getElementById('models').value='a'};
  document.getElementById('prompt').addEventListener('input',()=>{
    if (${resetModelOnInput} || ${resetModelOnFollowup} && document.querySelectorAll('.answer').length) document.getElementById('models').value='a';
  });
  document.getElementById('send').onclick=()=>{
    const prompt=document.getElementById('prompt').value;
    window.recordSubmit?.({prompt,model:document.getElementById('models').value});
    document.getElementById('busy').hidden=false;
    // Real chat sites render the submitted user bubble beside the
    // answer. Without it (and with the composer never cleared) the
    // only dispatch-bound evidence was sampling the 350 ms busy
    // window, which a loaded CI runner can miss entirely, failing
    // the serving gate with BROWSER_CONVERSATION_CONFLICT (or, with
    // no done marker, losing the terminal leg entirely). The echo
    // plus the cleared composer are persistent evidence, exactly as
    // on a real chat site; tests that specifically prove the
    // retained-composer path restore the draft after dispatch.
    const echo=document.createElement('div'); echo.className='user-echo'; echo.textContent=prompt; document.getElementById('answers').append(echo);
    document.getElementById('prompt').value='';
    const answer=document.createElement('div'); answer.className='answer'; answer.textContent='par'; document.getElementById('answers').append(answer);
    setTimeout(()=>{
      answer.textContent='Fixture answer';
      if (${ambiguous}) { const duplicate=answer.cloneNode(true); document.getElementById('answers').append(duplicate); }
      if (${siteError}) document.getElementById('error').hidden=false;
      if (!${neverDone}) document.getElementById('busy').hidden=true;
    },${generationMs});
    // neverDone means generation never completes: the answer keeps
    // streaming. A final-looking stable answer beside a stuck busy
    // marker is the busy-stuck shape reconciliation legitimately
    // serves after its silence proof, which is not this fixture.
    if (${neverDone}) setInterval(()=>{ answer.textContent += '.'; }, 1000);
  };
  </script>`
}
// Duck.ai-shaped custom picker: menuitemradio options with data-testid,
// trigger label = selected model, picker resets to default on New Chat.
const customSelectors = {
  composer: "#prompt", send: "#send", newChat: "#new", assistant: ".answer",
  busy: "#busy", error: "#error",
  modelTrigger: "#trigger", modelOptions: 'button[role="menuitemradio"]', modelIdAttribute: "data-testid"
}
const CUSTOM_MODELS = ["Model A", "Model B", "Model C", "Model D", "Model E", "Model F"]
function customPickerHtml({ asyncNewChatMs = 700, generationMs = 2000, conversationLayout = false, newChatAfterAnswer = null, newChatHiddenAlways = false, narrowSend = false, dupComposer = false, dupSend = false, narrowAfterFirstSend = false, dupNewChat = false, challengeOnDispatch = 0, challengeSolveMs = 0, badgeAlways = false, sendNoop = false, sendDead = false, slowDispatchMs = 0, badgeOnDispatch = 0, slowModelIndex = -1, slowGenerationMs = 0, duckSendLabel = false, resetModelOnInput = false } = {}) {
  return `<!doctype html><meta charset="utf-8">
  <button id="new" ${newChatHiddenAlways ? "hidden" : ""}>New Chat</button><textarea id="prompt"></textarea>${duckSendLabel
    ? '<button id="tools" type="button">Tools</button><button id="dictate" type="button" aria-label="Dictate"></button><button id="voice" type="button" aria-label="Start voice chat"></button><button id="send" type="button" aria-label="Send" hidden></button>'
    : '<button id="send">Send</button>'}
  <h1 id="heading" hidden>Conversation</h1>
  <button id="trigger" aria-haspopup="menu" aria-expanded="false">Model A</button>
  <div id="menu" hidden>${CUSTOM_MODELS.map((m, i) =>
    `<button role="menuitemradio" data-testid="model-${i}" aria-checked="${i === 0}">${m}</button>`).join("")}</div>
  <div id="busy" hidden>Generating</div><div id="error" hidden>Error</div><section id="answers"></section>
  <script>
  let current = 0;
  const trigger = document.getElementById('trigger'), menu = document.getElementById('menu');
  const setModel = (i) => { current = i; trigger.textContent = ${JSON.stringify(CUSTOM_MODELS)}[i];
    [...menu.children].forEach((b, j) => b.setAttribute('aria-checked', String(j === i))); };
  if (${resetModelOnInput}) document.getElementById('prompt').addEventListener('input', () => setModel(0));
  trigger.onclick = () => { menu.hidden = !menu.hidden; trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  [...menu.children].forEach((b, i) => b.onclick = () => { setModel(i); menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } });
  document.getElementById('new').onclick = () => {
    const clear = () => { document.getElementById('answers').replaceChildren(); document.getElementById('prompt').value=''; setModel(0);
      ${conversationLayout ? "trigger.hidden = false; document.getElementById('heading').hidden = true; document.getElementById('prompt').placeholder = 'Ask anything';" : ""} };
    if (${asyncNewChatMs} > 0 && document.querySelectorAll('.answer').length) setTimeout(clear, ${asyncNewChatMs}); else clear();
  };
  document.getElementById('send').onclick = () => {
    window.recordSubmit?.({ model: current });
    // Slow-model variant only: real chat sites render the submitted
    // user bubble beside the answer, and uncertain-turn
    // reconciliation binds a landed answer to its dispatch through
    // that prompt echo. Without it the landed slow answer is
    // correctly refused as unbound (BROWSER_TURN_UNCERTAIN) no
    // matter how long the test waits, so round 3 could never serve
    // it. Scoped to this variant so other custom-picker fixtures
    // keep their exact DOM shape.
    if (${slowModelIndex} >= 0) {
      const echo = document.createElement('div'); echo.className = 'user-echo';
      echo.textContent = document.getElementById('prompt').value;
      document.getElementById('answers').append(echo);
    }
    document.getElementById('prompt').value = '';
    ${conversationLayout ? "trigger.hidden = true; menu.hidden = true; document.getElementById('heading').hidden = false; document.getElementById('prompt').placeholder = 'Reply...';" : ""}
    ${newChatAfterAnswer === "hidden" ? "document.getElementById('new').hidden = true;" : ""}
    ${newChatAfterAnswer === "duplicate" ? "document.body.append(document.getElementById('new').cloneNode(true));" : ""}
    document.getElementById('busy').hidden = false;
    const answer = document.createElement('div'); answer.className = 'answer'; answer.textContent = 'par';
    // Slow-model variant (owner round-2 shape): one model generates far
    // past the observation bound and shows no answer element until it
    // lands, so its turn is left uncertain while the others answer.
    const slow = current === ${slowModelIndex};
    if (!slow) document.getElementById('answers').append(answer);
    // Burst-triggered bot check (owner v0.1.6): the Nth dispatch across
    // all tabs (shared localStorage) raises a visible challenge frame;
    // generation completes only after the human clears it
    // (challengeSolveMs simulates the human; 0 = never solved).
    const dispatchCount = Number(localStorage.getItem('dispatches') || 0) + 1;
    localStorage.setItem('dispatches', String(dispatchCount));
    if (${badgeOnDispatch} > 0 && dispatchCount === ${badgeOnDispatch}) {
      const badge = document.createElement('div'); badge.className = 'grecaptcha-badge';
      badge.style.cssText = 'position:fixed;right:0;bottom:10px;width:256px;height:60px;z-index:9';
      badge.innerHTML = '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?size=invisible" width="256" height="60"></iframe>';
      document.body.append(badge);
    }
    if (${challengeOnDispatch} > 0 && dispatchCount === ${challengeOnDispatch}) {
      const frame = document.createElement('iframe');
      frame.title = 'reCAPTCHA'; frame.src = 'https://www.google.com/recaptcha/api2/anchor';
      frame.width = '300'; frame.height = '80'; document.body.append(frame);
      if (${challengeSolveMs} > 0) setTimeout(() => {
        frame.remove();
        setTimeout(() => { answer.textContent = 'OK'; document.getElementById('busy').hidden = true; }, ${generationMs});
      }, ${challengeSolveMs});
    } else if (slow) {
      setTimeout(() => { answer.textContent = 'OK'; document.getElementById('answers').append(answer); document.getElementById('busy').hidden = true; }, ${slowGenerationMs});
    } else {
      setTimeout(() => { answer.textContent = 'OK'; document.getElementById('busy').hidden = true; }, ${generationMs});
    }
  };
  // Narrow-window variants (owner v0.1.4: page refreshes home, then every
  // probe dies BROWSER_LAYOUT_CHANGED stage new-chat with zero sends).
  // narrowSend: Send/Ask hidden until the composer is non-empty.
  // dupComposer/dupSend: a second Playwright-visible copy parked
  // off-viewport (mobile+desktop variants both rendered).
  // narrowAfterFirstSend: first load is the wide layout (discovery and
  // the first answer work); after the first send a persisted narrow
  // state makes every later home load render all three narrow traits.
  const applyNarrow = () => {
    const prompt = document.getElementById('prompt'), send = document.getElementById('send');
    const offscreen = (node) => { const clone = node.cloneNode(true); clone.removeAttribute('id');
      clone.style.cssText = 'position:fixed;left:-9999px;top:0;width:200px;height:40px'; document.body.append(clone); return clone; };
    if (${dupComposer} || ${narrowAfterFirstSend}) { const clone = offscreen(prompt); clone.id = 'prompt'; }
    if (${dupSend} || ${narrowAfterFirstSend}) { const clone = offscreen(send); clone.id = 'send'; }
    if (${narrowSend} || ${narrowAfterFirstSend}) {
      send.hidden = !prompt.value;
      prompt.addEventListener('input', () => { send.hidden = !prompt.value; });
    }
  };
  if (${dupNewChat}) { const clone = document.getElementById('new').cloneNode(true);
    clone.style.cssText = 'position:fixed;left:-9999px;top:0;width:80px;height:20px'; document.body.append(clone); }
  if (${narrowSend} || ${dupComposer} || ${dupSend}) applyNarrow();
  if (${narrowAfterFirstSend}) {
    if (localStorage.getItem('narrow')) applyNarrow();
    document.getElementById('send').addEventListener('click', () => localStorage.setItem('narrow', '1'));
  }
  // Permanent invisible-reCAPTCHA badge (owner v0.1.7 suspect): a visible
  // 256x60 badge iframe pinned bottom-right on every page load. It is NOT
  // an interactive challenge and must never gate dispatch.
  if (${badgeAlways}) {
    const badge = document.createElement('div'); badge.className = 'grecaptcha-badge';
    badge.style.cssText = 'position:fixed;right:0;bottom:10px;width:256px;height:60px;z-index:9';
    badge.innerHTML = '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?size=invisible" width="256" height="60"></iframe>';
    document.body.append(badge);
    const badge2 = document.createElement('div'); badge2.className = 'grecaptcha-badge';
    badge2.style.cssText = 'position:fixed;left:0;bottom:10px;width:256px;height:60px;z-index:9';
    badge2.innerHTML = '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor" width="256" height="60"></iframe>';
    document.body.append(badge2);
  }
  // Send click no-op: the button click lands but the site does not submit
  // (overlay/icon-child shape); Enter in the composer would submit, so
  // submissions prove whether Enter was pressed. sendDead: neither
  // path submits.
  if (${duckSendLabel}) {
    const syncSend = () => { const filled = !!document.getElementById('prompt').value;
      document.getElementById('send').hidden = !filled;
      document.getElementById('voice').hidden = filled;
      document.getElementById('dictate').hidden = filled; };
    document.getElementById('prompt').addEventListener('input', syncSend);
    setInterval(syncSend, 50); syncSend();
  }
  if (${sendNoop} || ${sendDead}) {
    const real = document.getElementById('send').onclick;
    document.getElementById('send').onclick = () => {};
    if (!${sendDead}) document.getElementById('prompt').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); real(); }
    });
  }
  // Slow dispatch evidence (R1): the Send click is accepted and queued
  // by the site, but nothing observable happens for slowDispatchMs —
  // composer still holds the exact draft, no busy, no answer. Enter
  // would dispatch immediately, so an Enter "recovery" inside the
  // evidence window submits a second identical turn when the queued
  // click lands.
  if (${slowDispatchMs} > 0) {
    const real = document.getElementById('send').onclick;
    document.getElementById('send').onclick = () => setTimeout(real, ${slowDispatchMs});
    document.getElementById('prompt').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); real(); }
    });
  }
  </script>`
}
// Production-shaped Duck.ai (owner Luna red-X, v0.1.12): production
// selectors end to end, default model preselected with an ABBREVIATED
// trigger label ("6 Luna" vs catalogue "GPT-6 Luna" — the preserve
// fast path can never hit), picker resets to the default on New Chat,
// Send appears only after fill, Reply composer has no picker, answer
// under h3[data-response-heading="active"], PLUS option disabled.
const DUCK_MODELS = [
  { name: "GPT-6 Luna", abbrev: "6 Luna" },
  { name: "Claude Haiku 5.5", abbrev: "Haiku 5.5" },
  { name: "GPT-5.4 mini", abbrev: "5.4 mini" },
  { name: "gpt-oss 120B", abbrev: "oss 120B" },
  { name: "Gemma 4 31B", abbrev: "Gemma 31B" },
  { name: "Mistral Small 4", abbrev: "Mistral 4" }
]
function duckProductionHtml({ lunaMs = 300, otherMs = 300, duckPushback = "none" } = {}) {
  return `<!doctype html><meta charset="utf-8"><title>Duck.ai</title>
  <button id="new">New Chat</button><section id="answers"></section>
  <form><textarea name="user-prompt" placeholder="Ask anything privately"></textarea>
  <button type="button">Tools</button>
  <button type="button" aria-label="Dictate"></button>
  <button type="button" aria-label="Start voice chat"></button>
  <button type="button" data-testid="model-picker-button" aria-expanded="false">${DUCK_MODELS[0].abbrev}</button>
  <button type="button" aria-label="Send" hidden></button></form>
  <div id="menu" hidden>${DUCK_MODELS.map((m, i) =>
    `<button role="menuitemradio" data-testid="ui-model-${i}" aria-checked="${i === 0}">${m.name}</button>`).join("")}
    <button role="menuitemradio" data-testid="ui-plus" aria-checked="false" disabled>GPT-6 Pro PLUS</button></div>
  <button aria-label="Stop generating" hidden>Stop</button>
  <script>
  const MODELS = ${JSON.stringify(DUCK_MODELS)};
  let current = 0;
  const trigger = document.querySelector('[data-testid="model-picker-button"]');
  const menu = document.getElementById('menu');
  const prompt = document.querySelector('textarea[name="user-prompt"]');
  const send = document.querySelector('button[aria-label="Send"]');
  const busy = document.querySelector('button[aria-label="Stop generating"]');
  const setModel = (i) => { current = i; trigger.textContent = MODELS[i].abbrev;
    [...menu.querySelectorAll('[role="menuitemradio"]')].forEach((b, j) => b.setAttribute('aria-checked', String(j === i))); };
  trigger.onclick = () => { window.__pickerOpens = (window.__pickerOpens || 0) + 1;
    menu.hidden = !menu.hidden; trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  [...menu.querySelectorAll('[role="menuitemradio"]')].forEach((b, i) => b.onclick = () => {
    if (i < MODELS.length) setModel(i); menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } });
  const syncSend = () => { const filled = !!prompt.value; send.hidden = !filled;
    document.querySelector('button[aria-label="Dictate"]').hidden = filled;
    document.querySelector('button[aria-label="Start voice chat"]').hidden = filled; };
  prompt.addEventListener('input', syncSend); setInterval(syncSend, 50); syncSend();
  document.getElementById('new').onclick = () => {
    document.getElementById('answers').replaceChildren(); prompt.value = ''; setModel(0);
    trigger.hidden = false; prompt.placeholder = 'Ask anything privately'; syncSend(); };
  send.onclick = () => {
    window.recordSubmit?.({ model: current, prompt: prompt.value });
    prompt.value = ''; syncSend();
    trigger.hidden = true; menu.hidden = true; prompt.placeholder = 'Reply to Duck.ai';
    const dispatchCount = Number(localStorage.getItem('dispatches') || 0) + 1;
    localStorage.setItem('dispatches', String(dispatchCount));
    if (${JSON.stringify(duckPushback)} === 'rate-limit' && dispatchCount > 12) {
      const alert = document.createElement('p'); alert.setAttribute('role', 'alert');
      alert.textContent = 'Rate limited'; document.body.append(alert);
      return;
    }
    busy.hidden = false;
    const turn = document.createElement('div');
    turn.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
      '<div><div class="space-y-4 whitespace-normal"><p></p></div></div>';
    if (${JSON.stringify(duckPushback)} === 'thinking-match' && current === 0) {
      const thinking = document.createElement('div');
      thinking.innerHTML = '<h3 data-response-heading="active">Duck.ai said</h3>' +
        '<div><div class="space-y-4 whitespace-normal"><p>Thinking</p></div></div>';
      document.getElementById('answers').append(thinking);
    }
    document.getElementById('answers').append(turn);
    setTimeout(() => { turn.querySelector('p').textContent = 'OK';
      if (!(${JSON.stringify(duckPushback)} === 'busy-stuck-luna' && current === 0)) busy.hidden = true; },
      current === 0 ? ${lunaMs} : ${otherMs});
  };
  </script>`
}
async function fixture(options = {}, targetSite = site) {
  const context = await browser.newContext()
  const submissions = []
  await context.exposeBinding("recordSubmit", (_source, entry) => submissions.push({ ...entry, at: Date.now() }))
  await context.route("**/*", (route) => {
    if (route.request().url().startsWith("http://127.0.0.1:")) return route.continue()
    if (route.request().url() === targetSite.url) return route.fulfill({ contentType: "text/html", body: html(options) })
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(targetSite.url)
  return { context, page, submissions }
}

test("real DOM model discovery lists only enabled options and selects exact ID", async () => {
  const { context, page } = await fixture()
  try {
    await assertReady(page, site, selectors)
    const models = await discoverModels(page, site, selectors)
    assert.deepEqual([...models.values()].map((model) => model.name), ["Model A", "Model B"])
    assert.deepEqual([...models.keys()], [...(await discoverModels(page, site, selectors)).keys()])
    await selectModel(page, selectors, [...models.values()][1])
    assert.equal(await page.locator("#models").inputValue(), "b")
  } finally { await context.close() }
})
test("missing model picker fails closed instead of advertising an invented current model", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await assert.rejects(discoverModels(page, site, { ...selectors, modelSelect: undefined }), /BROWSER_CATALOGUE_UNAVAILABLE/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
test("one submit, full response, no partial success before generation finishes", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await freshChat(page, site, selectors)
    const text = await sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 20000 })
    assert.equal(text, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("uncertain completion times out without replaying a paid turn", async () => {
  const { context, page, submissions } = await fixture({ neverDone: true })
  try {
    await assert.rejects(sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 12000 }), /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("visible website error is not returned as an assistant success", async () => {
  const { context, page, submissions } = await fixture({ siteError: true })
  try {
    await assert.rejects(sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 20000 }), /BROWSER_SITE_ERROR/)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("multiple response columns are refused, not accidentally combined", async () => {
  const { context, page } = await fixture({ ambiguous: true })
  try { await assert.rejects(sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 20000 }), /BROWSER_AMBIGUOUS_RESPONSE/) }
  finally { await context.close() }
})
test("missing or duplicate composer is caught before any message is sent", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#prompt").evaluate((node) => node.remove())
    await assert.rejects(sendChat(page, site, selectors, { prompt: "hello" }), /BROWSER_LAYOUT_CHANGED/)
    await page.locator("body").evaluate((node) => { node.insertAdjacentHTML("beforeend", '<textarea id="prompt"></textarea><textarea id="prompt"></textarea>') })
    await assert.rejects(sendChat(page, site, selectors, { prompt: "hello" }), /BROWSER_LAYOUT_CHANGED/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
// Round 3 (2026-12-10, Magpie on Windows after PR #37): Duck.ai failed 6/6
// with 502 BROWSER_LAYOUT_CHANGED although discovery worked. uniqueVisible
// read a single instantaneous count(), so a SPA remount that briefly
// duplicated or detached a control failed the turn even though the layout
// was fine a moment later. A transient duplicate/absence must now settle;
// a permanent one must still fail closed with no submit.
test("transient duplicate composer settles and sends exactly once", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      const extra = document.createElement("textarea")
      extra.id = "prompt"
      body.append(extra)
      setTimeout(() => extra.remove(), 500)
    })
    const text = await sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 20000 })
    assert.equal(text, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("transient missing composer is re-read and sends exactly once", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      const node = document.getElementById("prompt")
      node.remove()
      setTimeout(() => document.getElementById("send").before(node), 500)
    })
    const text = await sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 20000 })
    assert.equal(text, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
// Round 3: Gemma failed 10/10 with 502 BROWSER_UI_TIMEOUT, and the bridge
// returned only the bare code, so no one could tell which wait expired.
// A click that never becomes actionable must now name its bounded stage.
test("unactionable control fails with its staged UI timeout, not a bare code", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("#send").evaluate((node) => { node.disabled = true })
    await assert.rejects(clickUIControl(page.locator("#send"), { timeoutMs: 100, stage: "probe-stage" }), /BROWSER_UI_TIMEOUT: probe-stage/)
    await assert.rejects(clickUIControl(page.locator("#send"), { timeoutMs: 100 }), /BROWSER_UI_TIMEOUT: control-click/)
  } finally { await context.close() }
})
// Gemma needs ~10 s after load before typing works (see sites.mjs), but the
// submit path probed composer actionability with a 2 s trial click while
// the fill right after it waits 10 s. A composer covered for 3 s must now
// send; with the old 2 s probe it timed out before the fill was reached.
test("composer covered for 3 s still sends (trial click tolerates slow hydration)", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      const veil = document.createElement("div")
      veil.style.cssText = "position:fixed;inset:0;z-index:9999"
      body.append(veil)
      setTimeout(() => veil.remove(), 3000)
    })
    const text = await sendChat(page, site, selectors, { prompt: "hello", timeoutMs: 15000 })
    assert.equal(text, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
// Round 3 (2026-12-10): Gemma completion rule, verified in sendChat
// (src/browser/ui.mjs). A turn completes only when (i) a NEW assistant
// element appears (visible count grows to exactly expectedAnswers + 1),
// AND (ii) Stop was seen busy and then detached, AND (iii) the text is
// stable 300 ms. Evidence: two turns on the SAME model give assistant
// count 2, not 1 (texts ["OK\n", "OK\n"]; round-2's count of 1 was a
// model-switch artifact), and a Test-shaped "hi" probe FALSE-COMPLETED
// at 2,389 ms on stale turn-2 text ("OK") with the count stuck at 2 and
// no new reply started. Stability of the last-assistant text alone is
// never completion. No Gemma selector change is justified: all pins held.
async function gemmaFixture({ noNewAnswer = false, preExisting = 0, picker = false } = {}) {
  const gemma = siteById("gemma")
  const context = await browser.newContext()
  const submissions = []
  await context.exposeBinding("recordSubmit", (_source, entry) => submissions.push(entry))
  await context.route("**/*", (route) => {
    if (route.request().url() === gemma.url) return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
  ${picker ? `<button aria-haspopup="menu" aria-expanded="false">Gemma 4 26B</button><div id="menu" hidden><button role="menuitem">Gemma 4 26B</button><button role="menuitem">GPT-5.4 Mini</button></div>` : ""}
  <button aria-label="Start a new chat from the sidebar">New chat</button>
  <textarea></textarea><button aria-label="Send message">Send</button>
  <button aria-label="Stop generating" hidden>Stop</button>
  <section id="answers">${"<div class=\"chat-markdown bg-transparent text-foreground\">OK</div>".repeat(preExisting)}</section>
  <script>
  document.querySelector('[aria-label="Start a new chat from the sidebar"]').onclick=()=>{ document.getElementById('answers').replaceChildren(); };
  document.querySelector('[aria-label="Send message"]').onclick=()=>{
    window.recordSubmit?.({prompt:document.querySelector('textarea').value});
    const stop=document.querySelector('[aria-label^="Stop"]');
    stop.hidden=false;
    // Submitted user bubble: persistent dispatch-bound evidence, as
    // in the basic fixture (busy alone is a 350 ms sampling race).
    const echo=document.createElement('div'); echo.className='user-echo'; echo.textContent=document.querySelector('textarea').value; document.getElementById('answers').append(echo);
    document.querySelector('textarea').value='';
    if (!${noNewAnswer}) {
      const answer=document.createElement('div'); answer.className='chat-markdown bg-transparent text-foreground'; answer.textContent='par'; document.getElementById('answers').append(answer);
      setTimeout(()=>{ answer.textContent='OK'; stop.hidden=true; },350);
    } else setTimeout(()=>{ stop.hidden=true; },350);
  };
  ${picker ? `
  const trigger=document.querySelector('[aria-haspopup="menu"]');
  trigger.onclick=()=>{ document.getElementById('menu').hidden=false; trigger.setAttribute('aria-expanded','true'); };
  document.querySelectorAll('[role="menuitem"]').forEach((item)=>item.onclick=()=>{ trigger.textContent=item.textContent; trigger.setAttribute('aria-expanded','false'); document.getElementById('menu').hidden=true; });
  document.addEventListener('keydown',(event)=>{ if (event.key==='Escape') { document.getElementById('menu').hidden=true; trigger.setAttribute('aria-expanded','false'); } });` : ""}
  </script>` })
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(gemma.url)
  return { context, page, submissions }
}
test("gemma same-model two turns grow the assistant count 1 to 2, both replies OK", async () => {
  const { context, page, submissions } = await gemmaFixture()
  const gemma = siteById("gemma")
  try {
    const first = await sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 20000 })
    assert.equal(first, "OK")
    assert.equal(await page.locator(gemma.selectors.assistant).filter({ visible: true }).count(), 1)
    const second = await sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 20000, expectedAnswers: 1 })
    assert.equal(second, "OK")
    assert.equal(await page.locator(gemma.selectors.assistant).filter({ visible: true }).count(), 2)
    assert.deepEqual(await page.locator(gemma.selectors.assistant).filter({ visible: true }).evaluateAll((nodes) => nodes.map((node) => node.innerText)), ["OK", "OK"])
    assert.equal(submissions.length, 2)
  } finally { await context.close() }
})
test("gemma stale turn-2 text never completes when no new element appears", async () => {
  // Test-shaped probe: two prior turns left two stable "OK" answers and
  // the site shows Stop briefly, then hides it, but starts no new reply
  // (count stays 2, no new POST beyond the one submit). The stable stale
  // text must time out, not return "OK" as the new turn's answer.
  const { context, page, submissions } = await gemmaFixture({ noNewAnswer: true, preExisting: 2 })
  const gemma = siteById("gemma")
  try {
    await assert.rejects(sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 12000, expectedAnswers: 2 }), /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(submissions.length, 1)
    assert.equal(await page.locator(gemma.selectors.assistant).filter({ visible: true }).count(), 2)
  } finally { await context.close() }
})
// Gemma parity (owner 2026-12-16: every Duck.ai fix must reach Gemma).
// Live guest evidence same day: send is "Send message", present but
// DISABLED in the empty composer, enabled after typing; composer
// textbox "Ask Gemma AI"; composer buttons Add files / model picker
// labelled with the current model / Search Pro / Send message;
// suggestion chips below; TWO new-chat controls (sidebar aria-label
// plus "New Chat ⌘⇧U"); 23 picker items, none disabled, 13 carrying a
// clickable UPGRADE badge that discovery must exclude by badge text.
const GEMMA_FREE = ["GPT-5.4 Mini", "Gemini 3.1 Flash Lite Preview", "Gemma 4 26B", "Llama 4 Maverick", "Llama 4 Scout", "DeepSeek V4 Flash"]
async function gemmaParityFixture({ decoys = false, sidebarHidden = false, hydrationWipe = false, externalUpgradeBadge = false } = {}) {
  const gemma = siteById("gemma")
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const submissions = [], clicks = []
  await context.exposeBinding("recordSubmit", (_s, entry) => submissions.push(entry))
  await context.exposeBinding("recordClick", (_s, entry) => clicks.push(entry))
  const upgrade = ["GPT-5.4", "Claude Sonnet 4.6", "Gemini 3.1 Pro Preview"]
  const upgradeRows = upgrade.map((m) => externalUpgradeBadge
    ? `<div class="model-row"><button role="menuitem">${m}</button><span class="upgrade-badge">UPGRADE</span></div>`
    : `<button role="menuitem">${m} <span>UPGRADE</span></button>`).join("")
  await context.route("**/*", (route) => {
    if (route.request().url() !== gemma.url) return route.abort()
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
  <style>button{width:150px;height:36px}textarea{width:500px;height:60px}</style>
  ${decoys ? `<div style="position:fixed;top:0;left:0"><button aria-haspopup="menu" aria-expanded="false">Profile</button>
  <textarea aria-label="Search chats"></textarea></div>` : ""}
  <aside style="margin-top:300px"><button aria-label="Start a new chat from the sidebar" ${sidebarHidden ? "hidden" : ""}>New chat</button>
  <button id="alt-new">New Chat ⌘⇧U</button></aside>
  <main><section id="answers"></section>
  <div id="composer"><button aria-label="Add files">+</button>
  <textarea aria-label="Ask Gemma AI" placeholder="Ask Gemma AI"></textarea>
  <button id="trigger" aria-haspopup="menu" aria-expanded="false">${GEMMA_FREE[0]}</button>
  <button id="search-pro">Search Pro</button>
  <button id="send" aria-label="Send message" disabled>Send</button></div>
  <div id="menu" hidden>${GEMMA_FREE.map((m) => `<button role="menuitem">${m}</button>`).join("")}${upgradeRows}</div>
  <div>${["Summary", "Code", "Design", "Research", "Get Inspired", "Think Deeply", "Learn Gently"].map((c) => `<button class="chip">${c}</button>`).join("")}</div>
  <button aria-label="Stop generating" hidden>Stop</button></main>
  <script>
  let current = ${JSON.stringify(GEMMA_FREE[0])};
  const ta = document.querySelector('#composer textarea'), send = document.getElementById('send'),
    trigger = document.getElementById('trigger'), menu = document.getElementById('menu');
  const sync = () => { send.disabled = !ta.value.trim() };
  ta.addEventListener('input', sync); setInterval(sync, 50);
  ${hydrationWipe ? `let wiped = false; ta.addEventListener('input', () => {
    if (!wiped && ta.value) { wiped = true; setTimeout(() => { ta.value = ''; sync(); }, 120); } });` : ""}
  trigger.onclick = () => { menu.hidden = !menu.hidden; trigger.setAttribute('aria-expanded', String(!menu.hidden)); };
  [...menu.children].forEach((b) => b.onclick = () => {
    current = b.textContent.replace('UPGRADE', '').trim(); trigger.textContent = current;
    menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); });
  window.upgradeOptionClicks = 0;
  document.querySelectorAll('.model-row [role="menuitem"]').forEach((option) => option.addEventListener('click', () => window.upgradeOptionClicks++));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } });
  const fresh = () => { document.getElementById('answers').replaceChildren(); ta.value = ''; sync(); };
  document.querySelector('[aria-label="Start a new chat from the sidebar"]').onclick = fresh;
  document.getElementById('alt-new').onclick = fresh;
  document.querySelectorAll('.chip').forEach((c) => c.onclick = () => window.recordClick?.(c.textContent));
  document.getElementById('search-pro').onclick = () => window.recordClick?.('Search Pro');
  document.querySelector('[aria-label="Add files"]').onclick = () => window.recordClick?.('Add files');
  send.onclick = () => { if (send.disabled) return;
    window.recordSubmit?.({ model: current, prompt: ta.value }); ta.value = ''; sync();
    const stop = document.querySelector('[aria-label^="Stop"]'); stop.hidden = false;
    const a = document.createElement('div'); a.className = 'chat-markdown bg-transparent text-foreground'; a.textContent = 'par';
    document.getElementById('answers').append(a);
    setTimeout(() => { a.textContent = 'OK'; stop.hidden = true; }, 350); };
  </script>` })
  })
  const page = await context.newPage()
  await page.goto(gemma.url)
  return { context, page, submissions, clicks }
}
test("gemma parity: production map, 6 models x 3 rounds plus keyed continuation, UPGRADE excluded", async () => {
  const { context, submissions, clicks } = await gemmaParityFixture()
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 60000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    // Clickable UPGRADE-badged items are never advertised as usable.
    assert.deepEqual([...listed.values()].map((m) => m.name), GEMMA_FREE)
    const byName = Object.fromEntries([...listed.values()].map((m) => [m.name, m.id]))
    for (let round = 1; round <= 3; round++) {
      const before = submissions.length
      const results = await Promise.all(GEMMA_FREE.map((name) =>
        runtime.chatTurn(profile, { model: byName[name], max_tokens: 16, messages: [{ role: "user", content: "hi" }] })))
      assert.deepEqual(results.map((r) => r.text), Array(6).fill("OK"), `round ${round}`)
      assert.equal(submissions.length - before, 6, `round ${round} dispatched`)
      assert.deepEqual(submissions.slice(before).map((s) => s.model).sort(), [...GEMMA_FREE].sort())
    }
    const first = await runtime.chatTurn(profile, { model: byName[GEMMA_FREE[2]], messages: [{ role: "user", content: "remember ORCHID" }] }, undefined, { key: "agent-1" })
    const second = await runtime.chatTurn(profile, { model: byName[GEMMA_FREE[2]], conversation_id: first.conversationId,
      messages: [{ role: "user", content: "remember ORCHID" }, { role: "assistant", content: first.text }, { role: "user", content: "what word?" }] })
    assert.equal(second.conversationId, first.conversationId)
    assert.equal(submissions.length, 20)
    assert.deepEqual(clicks, [], "chips, Search Pro and Add files are never clicked")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("Gemma excludes a paid model when Upgrade is a sibling badge and refuses direct selection", async () => {
  const { context, page, submissions } = await gemmaParityFixture({ externalUpgradeBadge: true })
  const gemma = siteById("gemma")
  try {
    const models = await discoverModels(page, gemma, gemma.selectors)
    assert.deepEqual([...models.values()].map((model) => model.name), GEMMA_FREE)
    await assert.rejects(selectModel(page, gemma.selectors,
      { id: "paid-fixture", name: "GPT-5.4", value: "GPT-5.4" }), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(await page.evaluate(() => window.upgradeOptionClicks), 0)
    assert.equal(submissions.length, 0)
    await page.locator("#menu").evaluate((menu) => {
      menu.innerHTML = '<button role="menuitem">Upgrade Preview</button><button role="menuitem">Only free model</button><div class="model-row"><button role="menuitem">Paid row</button><span class="upgrade-badge">UPGRADE</span></div>'
    })
    const singleFree = await discoverModels(page, gemma, gemma.selectors)
    assert.deepEqual([...singleFree.values()].map((model) => model.name), ["Upgrade Preview", "Only free model"])
  } finally { await context.close() }
})

test("gemma parity: decoy menu button and decoy textarea never shadow composer or picker", async () => {
  const { context, page, submissions } = await gemmaParityFixture({ decoys: true })
  const gemma = siteById("gemma")
  try {
    const models = await discoverModels(page, gemma, gemma.selectors)
    assert.deepEqual([...models.values()].map((m) => m.name), GEMMA_FREE)
    await selectModel(page, gemma.selectors, [...models.values()][2])
    assert.equal(await sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 20000, expectedModel: [...models.values()][2] }), "OK")
    assert.deepEqual(submissions.map((s) => s.model), [GEMMA_FREE[2]])
  } finally { await context.close() }
})
test("gemma parity: hydration wiping the first fill is refilled pre-submit, exactly one dispatch", async () => {
  const { context, page, submissions } = await gemmaParityFixture({ hydrationWipe: true })
  const gemma = siteById("gemma")
  try {
    assert.equal(await sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 20000 }), "OK")
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].prompt, "hi")
  } finally { await context.close() }
})
test("gemma parity: hidden sidebar resolves the second New Chat control without a home reload", async () => {
  const { context, page, submissions } = await gemmaParityFixture({ sidebarHidden: true })
  const gemma = siteById("gemma")
  try {
    assert.equal(await sendChat(page, gemma, gemma.selectors, { prompt: "hi", timeoutMs: 20000 }), "OK")
    await page.evaluate(() => { window.__parityMarker = 1 })
    await freshChat(page, gemma, gemma.selectors)
    assert.equal(await page.evaluate(() => window.__parityMarker), 1, "alt New Chat used, no reload")
    assert.equal(await page.locator(gemma.selectors.assistant).filter({ visible: true }).count(), 0)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("old answer must be cleared by new-chat control before sending", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#answers").evaluate((node) => node.innerHTML = '<div class="answer">Private old history</div>')
    await assert.rejects(sendChat(page, site, selectors, { prompt: "hello" }), /BROWSER_CHAT_NOT_EMPTY/)
    await freshChat(page, site, selectors)
    assert.equal(await page.locator(".answer").count(), 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
test("a broken new-chat control falls back to site home and never reuses a conversation", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#answers").evaluate((node) => node.innerHTML = '<div class="answer">Old answer</div>')
    await page.locator("#new").evaluate((node) => node.onclick = () => {})
    await freshChat(page, site, selectors, { settleTimeoutMs: 800 })
    assert.equal(await page.locator(".answer").count(), 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
test("home navigation that restores history still fails closed", async () => {
  const { context, page, submissions } = await fixture({ brokenNewChat: true, preExistingAnswers: 1 })
  try {
    await assert.rejects(freshChat(page, site, selectors, { settleTimeoutMs: 800 }), /BROWSER_CHAT_NOT_EMPTY/)
    assert.equal(await page.locator(".answer").count(), 1)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
test("freshChat never navigates away a non-site tab", async () => {
  const { context, page } = await fixture()
  try {
    await page.goto("about:blank")
    await assert.rejects(freshChat(page, site, selectors), /BROWSER_LOGIN_REQUIRED/)
    assert.equal(page.url(), "about:blank")
  } finally { await context.close() }
})
test("freshChat waits for a live generation instead of leaving it", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("#answers").evaluate((node) => node.innerHTML = '<div class="answer">Generating</div>')
    await page.locator("#busy").evaluate((node) => { node.hidden = false; setTimeout(() => { node.hidden = true }, 900) })
    const started = Date.now()
    await freshChat(page, site, selectors)
    assert.ok(Date.now() - started >= 800, "must not click or navigate mid-generation")
    assert.equal(await page.locator(".answer").count(), 0)
  } finally { await context.close() }
})
// Owner report 2026-12-14 (Duck.ai in Magpie): Test models answered for
// the first model, then every later test failed in ~50 ms without
// reaching the website. freshChat read the DOM once, instantly, after
// the New Chat click; a SPA transition that keeps the previous chat
// rendered briefly therefore threw BROWSER_CHAT_NOT_EMPTY. It must wait,
// bounded, for the empty idle chat to render and hold.
test("freshChat waits out an async SPA new-chat transition", async () => {
  const { context, page, submissions } = await fixture({ asyncNewChatMs: 700 })
  try {
    await freshChat(page, site, selectors)
    assert.equal(await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 20000 }), "Fixture answer")
    assert.equal(await page.locator(".answer").count(), 1)
    await freshChat(page, site, selectors)
    assert.equal(await page.locator(".answer").count(), 0)
    assert.equal(await sendChat(page, site, selectors, { prompt: "hi", timeoutMs: 20000 }), "Fixture answer")
    assert.equal(submissions.length, 2)
  } finally { await context.close() }
})
test("rapid model-test sequence completes including a retest and a concurrent burst", async () => {
  // Generation lasts 2 s so the busy window is reliably sampled
  // even when host load stretches the completion poll period past
  // the default 350 ms fixture window: a missed busy marker drops
  // completion into the weakest-evidence 8 s stability class,
  // which beside slow preparation outlives the 15 s host budget
  // although the answer landed (ui-7/9 timeout). Assertions and
  // the host budget are unchanged.
  const { context, page, submissions } = await fixture({ asyncNewChatMs: 700, generationMs: 2000 })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 15000 })
  runtime.context = async () => context // Only the test injects a real local fixture browser.
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    // Magpie "Test models" shape: same tiny probe per model, no
    // conversation ID, max_tokens sent on the probe.
    const probe = (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "hi" }] })
    for (const name of ["Model A", "Model B", "Model A"]) {
      const result = await runtime.chatTurn(profile, probe(byName[name]))
      assert.equal(result.text, "Fixture answer")
    }
    const burst = await Promise.all([
      runtime.chatTurn(profile, probe(byName["Model A"])),
      runtime.chatTurn(profile, probe(byName["Model B"]))
    ])
    assert.deepEqual(burst.map((result) => result.text), ["Fixture answer", "Fixture answer"])
    // Exact model per Send; probes use bounded parallel tabs in the
    // same isolated window, connected tab never navigated away.
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), ["a", "a", "a", "b", "b"])
    assert.ok(context.pages().includes(page))
    assert.ok(context.pages().length <= 6)
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("a probe arriving while generation is in flight dispatches on its own tab in parallel", async () => {
  const { context, submissions } = await fixture({ generationMs: 6000 })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const started = Date.now()
    const [first, second] = await Promise.all([
      runtime.chatTurn(profile, { model: byName["Model A"], messages: [{ role: "user", content: "first" }] }),
      runtime.chatTurn(profile, { model: byName["Model B"], messages: [{ role: "user", content: "second" }] })
    ])
    assert.equal(first.text, "Fixture answer")
    assert.equal(second.text, "Fixture answer")
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), ["a", "b"])
    // Dispatches overlap the first generation (parallel, not serial
    // behind slow generation) while staying staggered >= ~1.5 s
    // apart so the burst is not bot-like simultaneous traffic. The
    // upper bound is the 6 s generation itself: preparation of the
    // second tab (navigate/select/fill/preflight) legitimately adds
    // seconds under load, but a serial dispatch could not land
    // before the first generation finished.
    const dispatchGap = submissions[1].at - submissions[0].at
    assert.ok(dispatchGap >= 1500 && dispatchGap < 6000, `dispatch gap ${dispatchGap}ms`)
    assert.ok(Date.now() - started < 20000, "parallel probes must not serialize behind slow generation")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("host abort mid-generation: completion is observed, next probes are not poisoned", async () => {
  const { context, submissions } = await fixture({ generationMs: 2500 })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  const controller = new AbortController()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const pending = runtime.chatTurn(profile, { model: byName["Model A"], messages: [{ role: "user", content: "hi" }] }, controller.signal)
    for (let waited = 0; submissions.length === 0 && waited < 10_000; waited += 25) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(submissions.length, 1)
    controller.abort()
    await assert.rejects(pending, { name: "AbortError" })
    // The dispatched turn is observed to completion in the queue and
    // recorded, so it does not poison later probes as uncertain: the
    // next probe and an identical repeat both send fresh and complete.
    const next = await runtime.chatTurn(profile, { model: byName["Model B"], messages: [{ role: "user", content: "different" }] })
    assert.equal(next.text, "Fixture answer")
    const repeat = await runtime.chatTurn(profile, { model: byName["Model A"], messages: [{ role: "user", content: "hi" }] })
    assert.equal(repeat.text, "Fixture answer")
    assert.deepEqual(submissions.map((entry) => entry.model), ["a", "b", "a"])
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("tab closed mid-sequence promotes a clean warm probe and round two still dispatches", async () => {
  const { context, page, submissions } = await fixture({ asyncNewChatMs: 300 })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 15000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const probe = (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "hi" }] })
    assert.equal((await runtime.chatTurn(profile, probe(byName["Model A"]))).text, "Fixture answer")
    assert.equal(context.pages().length, 2, "connected tab plus completed warm probe")
    await page.close()
    assert.equal(context.pages().length, 1, "the open warm probe keeps this browser context alive")
    assert.equal((await runtime.chatTurn(profile, probe(byName["Model B"]))).text, "Fixture answer")
    assert.equal((await runtime.chatTurn(profile, probe(byName["Model A"]))).text, "Fixture answer")
    assert.deepEqual(submissions.map((entry) => entry.model), ["a", "b", "a"])
    // Round two reuses the warm tab itself as the probe tab (fresh
    // chat per probe); no replacement anchor/catalogue tab is opened
    // until a later discovery or keyed turn needs one.
    assert.equal(context.pages().length, 1, "warm reuse did not create a replacement browser window")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("closed anchor waits for warm cleanup, then dispatches concurrent round two safely", async () => {
  const { context, page, submissions } = await fixture({ asyncNewChatMs: 300, modelCount: 3 })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 15_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const probe = (model) => ({ model, max_tokens: 16, messages: [{ role: "user", content: "same harmless fixture probe" }] })
    assert.equal((await runtime.chatTurn(profile, probe(byName["Fixture model 0"]))).text, "Fixture answer")
    const entry = [...runtime.pool(profile).entries.values()][0]
    const warm = entry.page
    assert.equal(runtime.pool(profile).isWarm(warm), true)
    entry.busy = true // simulate the bounded post-answer cleanup window
    await page.close()
    const pending = Promise.all([
      runtime.chatTurn(profile, probe(byName["Fixture model 1"])),
      runtime.chatTurn(profile, probe(byName["Fixture model 2"]))
    ])
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(submissions.length, 1, "the busy warm page is not reused or dispatched to")
    assert.equal(context.pages().length, 1, "no replacement tab is opened while recovery waits")
    entry.busy = false
    const results = await pending
    assert.deepEqual(results.map((result) => result.text), ["Fixture answer", "Fixture answer"])
    assert.equal(submissions.length, 3, "both independent round-two probes dispatch once")
    assert.deepEqual(submissions.slice(1).map((row) => row.model).sort(), ["value-1", "value-2"])
    assert.equal(context.pages().length, 3, "the safe warm tab is promoted inside the existing context")
    assert.equal(runtime.connectedPages.get(profile), warm)
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

test("abort after submit observes boundedly, then times out without another send", async () => {
  const { context, page, submissions } = await fixture({ neverDone: true })
  const controller = new AbortController()
  try {
    const pending = sendChat(page, site, selectors, { prompt: "hello", signal: controller.signal, abortObserveMs: 500 })
    // Abort only after the single submission is observed: a fixed delay
    // races pre-submit UI stages on slow machines and aborts before Send.
    for (let waited = 0; submissions.length === 0 && waited < 10_000; waited += 25) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    controller.abort()
    await assert.rejects(pending, /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})
test("runtime runs same-profile fresh turns with bounded retained conversation tabs", async () => {
  const { context, page, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context // Only the test injects a real local fixture browser.
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const model = [...listed.values()].find((entry) => entry.name === "Model B").id
    const request = (content) => ({ model, messages: [{ role: "system", content: "instructions" }, { role: "user", content }] })
    const answers = await Promise.all([runtime.chat(profile, request("first")), runtime.chat(profile, request("second"))])
    assert.deepEqual(answers, ["Fixture answer", "Fixture answer"])
    assert.equal(submissions.length, 2)
    assert.ok(submissions.every((row) => row.prompt.includes("SYSTEM:\ninstructions") && row.model === "b"))
    assert.ok(submissions.some((row) => row.prompt.includes("USER:\nfirst")))
    assert.ok(submissions.some((row) => row.prompt.includes("USER:\nsecond") && !row.prompt.includes("USER:\nfirst")))
    assert.ok(context.pages().length <= 3) // Connected tab plus bounded probe tabs.
  } finally { await runtime.dispose(); await context.close() }
})
test("optional host tools are exposed through the marker bridge; invalid required tools fail before submit", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).values()].find((entry) => entry.name === "Model B").id
    const messages = [{ role: "system", content: "Reply concisely." }, { role: "user", content: "hello" }]
    await assert.rejects(runtime.chat(profile, { model: "not-a-model", messages }), /BROWSER_MODEL_UNAVAILABLE/)
    await assert.rejects(runtime.chat(profile, { model, messages, tools: [{ type: "function", function: { name: "context7" } }], tool_choice: "required" }), /BROWSER_TOOL_SCHEMA_INVALID/)
    await assert.rejects(runtime.chat(profile, { model, messages: [
      { role: "assistant", content: null, tool_calls: [{ id: "fixture", type: "function" }] },
      { role: "tool", content: "fixture result" }, { role: "user", content: "continue" }
    ] }), /BROWSER_TOOL_HISTORY_INVALID/)
    await assert.rejects(runtime.chat(profile, { model, messages: [{ role: "user", content: [{ type: "image_url", image_url: {} }] }] }), /BROWSER_TEXT_ONLY/)
    assert.equal(submissions.length, 0)
    // OpenCode/MCP agent hosts can advertise optional host tools on every
    // call. The website has no native tool execution, so automatic tool
    // catalogs are ignored while the plain text transcript still dispatches.
    // Sampling/token parameters are likewise accepted and ignored.
    const answer = await runtime.chat(profile, {
      model, messages,
      tools: [{ type: "function", function: { name: "context7", parameters: { type: "object" } } }],
      tool_choice: "auto", parallel_tool_calls: true,
      temperature: 0, top_p: 1, max_tokens: 16, max_completion_tokens: 100,
      seed: 7, stop: ["never"], response_format: { type: "json_object" }
    })
    assert.equal(answer, "Fixture answer")
    assert.equal(submissions.length, 1)
    assert.ok(submissions[0].prompt.includes("SYSTEM:\nReply concisely."))
    assert.ok(submissions[0].prompt.includes("USER:\nhello"))
    assert.ok(submissions[0].prompt.includes("LOCAL AGENT TOOL BRIDGE (important):"))
    assert.ok(submissions[0].prompt.includes("[[MAXROUTER_TOOL_CALL]]"))
    assert.ok(submissions[0].prompt.includes('"name":"context7"'))
    assert.equal(context.pages().length, 2) // Connected tab plus the probe's own tab.
  } finally { await runtime.dispose(); await context.close() }
})
test("browser authorization completes only after explicit user confirmation", async () => {
  const { context } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors })
  runtime.context = async () => context
  try {
    const flow = await runtime.authorize()
    assert.equal(flow.method, "auto")
    let resolved = false
    const result = flow.callback().then((credential) => { resolved = true; return credential })
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(resolved, false)
    const response = await fetch(helperUrl(runtime), { method: "POST", headers: { origin: new URL(helperUrl(runtime)).origin } })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Discovered 2 enabled models/)
    const credential = await result
    assert.equal(runtime.cachedCatalogue(credential.access).size, 2)
    assert.equal(credential.type, "success")
    assert.equal(credential.method, "browser")
    assert.equal(credential.refresh, "browser:duckai")
    assert.match(credential.access, /^[0-9a-f-]{36}$/)
    assert.ok(!JSON.stringify(credential).includes("cookie"))
  } finally { await runtime.dispose(); await context.close() }
})
test("unmapped browser (AskAI) opens the site but cannot confirm credentials or submit a message", async () => {
  const target = siteById("askai")
  const { context, page, submissions } = await fixture({}, target)
  const runtime = new BrowserRuntime("askai")
  const cataloguesBefore = runtime.catalogues.size
  runtime.context = async () => context
  try {
    await page.goto("about:blank")
    const flow = await runtime.authorize()
    assert.equal(page.url(), target.url)
    assert.equal(await page.locator("#prompt").count(), 1)
    const helperPage = await (await fetch(helperUrl(runtime))).text()
    assert.ok(helperPage.includes("BROWSER_MAPPING_REQUIRED"))
    const response = await fetch(helperUrl(runtime), { method: "POST", headers: { origin: new URL(helperUrl(runtime)).origin } })
    assert.equal(response.status, 409)
    assert.ok((await response.text()).includes("BROWSER_MAPPING_REQUIRED"))
    assert.equal(runtime.catalogues.size, cataloguesBefore)
    assert.equal(submissions.length, 0)
    await runtime.dispose()
    await assert.rejects(flow.callback(), /BROWSER_MAPPING_REQUIRED/)
  } finally { await runtime.dispose(); await context.close() }
})
test("custom model picker uses stable attributes, filters locked/hidden options", async () => {
  const { context, page } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#picker", modelOptions: '[role="option"]', modelIdAttribute: "data-model-id" }
  try {
    await page.locator("body").evaluate((node) => {
      node.insertAdjacentHTML("beforeend", '<button id="picker">Models</button><section id="options" hidden><button role="option" data-model-id="hidden" hidden>Hidden</button><button role="option" data-model-id="one" aria-checked="true">Same label</button><button role="option" data-model-id="two" aria-checked="false">Same label</button><button role="option" data-model-id="locked" aria-disabled="true">Locked</button></section>')
      document.getElementById("picker").onclick = () => document.getElementById("options").hidden = false
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("options").hidden = true })
      document.querySelectorAll('[role="option"]').forEach((button) => button.onclick = () => {
        document.getElementById("picker").dataset.selected = button.dataset.modelId
        document.querySelectorAll('#options [role="option"]').forEach((node) => node.setAttribute("aria-checked", String(node === button)))
        document.getElementById("options").hidden = true
      })
    })
    const models = await discoverModels(page, site, custom)
    assert.equal(models.size, 2)
    assert.deepEqual([...models.values()].map((entry) => entry.value), ["one", "two"])
    assert.equal(await page.locator("#options").isVisible(), false)
    await selectModel(page, custom, [...models.values()][1])
    assert.equal(await page.locator("#picker").getAttribute("data-selected"), "two")
  } finally { await context.close() }
})
test("custom picker excludes inherited disabled and accessibility-hidden options and rechecks before selection", async () => {
  const { context, page } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#nested-picker", modelOptions: '[role="option"]', modelIdAttribute: "data-model-id" }
  try {
    await page.locator("body").evaluate((node) => {
      node.insertAdjacentHTML("beforeend", `<button id="nested-picker">Models</button><section id="nested-options" hidden>
        <fieldset disabled><button role="option" data-model-id="fieldset">Disabled fieldset model</button></fieldset>
        <div aria-disabled="true"><button role="option" data-model-id="disabled-group">Disabled group model</button></div>
        <div aria-hidden="true"><button role="option" data-model-id="hidden-group">Hidden group model</button></div>
        <div inert><button role="option" data-model-id="inert-group">Inert group model</button></div>
        <div><button role="option" data-model-id="enabled">Enabled model</button></div>
      </section>`)
      const menu = document.getElementById("nested-options")
      const trigger = document.getElementById("nested-picker")
      trigger.onclick = () => { menu.hidden = false; trigger.setAttribute("aria-expanded", "true") }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") { menu.hidden = true; trigger.setAttribute("aria-expanded", "false") }
      })
      window.nestedOptionClicks = 0
      menu.querySelectorAll('[role="option"]').forEach((option) => option.onclick = () => window.nestedOptionClicks++)
    })
    const models = await discoverModels(page, site, custom)
    assert.deepEqual([...models.values()].map(({ name }) => name), ["Enabled model"])
    const enabled = [...models.values()][0]
    await page.locator('[data-model-id="enabled"]').evaluate((option) => option.parentElement.setAttribute("aria-disabled", "true"))
    await assert.rejects(selectModel(page, custom, enabled), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(await page.evaluate(() => window.nestedOptionClicks), 0)
  } finally { await context.close() }
})
test("a duplicate model identifier fails discovery instead of silently aliasing models", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("#models").evaluate((node) => node.insertAdjacentHTML("beforeend", '<option value="a">Different model, duplicate ID</option>'))
    await assert.rejects(discoverModels(page, site, selectors), /BROWSER_CATALOGUE_AMBIGUOUS/)
  } finally { await context.close() }
})
test("queued cancellation returns promptly and never dispatches after previous turn", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const request = { model, messages: [{ role: "user", content: "first" }] }
    const first = runtime.chat(profile, request)
    const controller = new AbortController()
    const queued = runtime.chat(profile, request, controller.signal)
    controller.abort()
    await assert.rejects(queued, { name: "AbortError" })
    await first
    // Once predecessor settles, the cancelled queued operation also settles
    // without opening a tab or dispatching another message.
    await Promise.allSettled([...runtime.queues.values()])
    assert.equal(submissions.length, 1)
  } finally { await runtime.dispose(); await context.close() }
})

test("browser-managed session persists on restart but never crosses account/site profiles", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "browser-persist-")))
  const profile = newProfileId()
  const same = await profilePath("duckai", profile, { root })
  const otherAccount = await profilePath("duckai", newProfileId(), { root })
  const otherSite = await profilePath("arena", profile, { root })
  const options = {
    headless: true,
    ...(process.env.MAXROUTER_TEST_CHROMIUM ? { executablePath: process.env.MAXROUTER_TEST_CHROMIUM } : {}),
    args: ["--disable-dev-shm-usage"]
  }
  async function open(path, write = false) {
    const context = await chromium.launchPersistentContext(path, options)
    try {
      await context.route("**/*", (route) => route.request().url() === site.url
        ? route.fulfill({ contentType: "text/html", body: "<h1>Synthetic profile fixture</h1>" }) : route.abort())
      const page = context.pages()[0] || await context.newPage()
      await page.goto(site.url)
      if (write) await page.evaluate(() => { document.cookie = "fixture_session=synthetic; Max-Age=3600; Path=/; Secure; SameSite=Lax" })
      return await page.evaluate(() => document.cookie.includes("fixture_session=synthetic"))
    } finally { await context.close() }
  }
  try {
    assert.equal(await open(same, true), true)
    assert.equal(await open(same), true)
    assert.equal(await open(otherAccount), false)
    assert.equal(await open(otherSite), false)
  } finally { await rm(root, { recursive: true, force: true }) }
})
test("follow-up reuses its ID/tab, submits only the new turn and caches an exact retry", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const firstMessages = [{ role: "user", content: "initial question" }]
    const first = await runtime.chatTurn(profile, { model, messages: firstMessages }, undefined, { key: "host-session-one" })
    const nextMessages = [...firstMessages, { role: "assistant", content: first.text }, { role: "user", content: "follow-up question" }]
    const second = await runtime.chatTurn(profile, { model, messages: nextMessages, conversation_id: first.conversationId })
    assert.equal(first.conversationId, second.conversationId)
    assert.equal(runtime.pool(profile).entries.size, 1)
    assert.equal(context.pages().length, 2) // anchor/catalogue tab plus the conversation's own tab
    assert.equal(submissions.length, 2)
    assert.ok(submissions[1].prompt.includes("follow-up question"))
    assert.ok(!submissions[1].prompt.includes("initial question"))
    const retry = await runtime.chatTurn(profile, { model, messages: nextMessages, conversation_id: first.conversationId })
    assert.equal(retry.cached, true)
    assert.equal(retry.text, second.text)
    assert.equal(submissions.length, 2)
    await runtime.models(profile)
    await runtime.models(profile)
    assert.equal(context.pages().length, 2) // discovery reuses the anchor/catalogue tab, creates no chat/tab
  } finally { await runtime.dispose(); await context.close() }
})
test("missing host ID is inferred from an exact transcript continuation, reusing its tab (memory continuity)", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages })
    const next = await runtime.chatTurn(profile, { model, messages: [...messages, { role: "assistant", content: first.text }, { role: "user", content: "next" }] })
    assert.equal(first.conversationId, next.conversationId)
    assert.equal(submissions.length, 2)
    // Continuation reuses the first turn's tab and sends only the new
    // turn: no new chat per agent request, memory stays in one thread.
    assert.equal(context.pages().length, 2)
    assert.ok(submissions[1].prompt.includes("USER:\nnext"))
    assert.ok(!submissions[1].prompt.includes("USER:\nfirst"))
  } finally { await runtime.dispose(); await context.close() }
})
test("tab cap evicts LRU and old IDs cannot silently start a new website chat", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000, maxConversations: 1 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const first = await runtime.chatTurn(profile, { model, conversation_id: "session-a", messages: [{ role: "user", content: "a" }] })
    await runtime.chatTurn(profile, { model, conversation_id: "session-b", messages: [{ role: "user", content: "b" }] })
    assert.equal(context.pages().length, 2) // anchor/catalogue plus the one retained conversation tab
    assert.equal(runtime.pool(profile).entries.size, 1)
    await assert.rejects(runtime.chatTurn(profile, { model, conversation_id: first.conversationId, messages: [{ role: "user", content: "a" }] }), /BROWSER_CONVERSATION_CLOSED/)
    assert.equal(submissions.length, 2)
    assert.equal(await runtime.closeConversation(profile, "session-b"), true)
    assert.equal(context.pages().length, 1)
  } finally { await runtime.dispose(); await context.close() }
})
test("external history edits or model changes block continuation before another Send", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "protected" })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    await entry.page.locator(".answer").evaluate((node) => node.textContent = "changed outside plugin")
    await assert.rejects(runtime.chatTurn(profile, { model, conversation_id: first.conversationId, messages: [...messages, { role: "assistant", content: first.text }, { role: "user", content: "next" }] }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 1)
    assert.equal(entry.page.isClosed(), false)
  } finally { await runtime.dispose(); await context.close() }
})
test("cookie connection seeds only its isolated browser, discovers models and saves no raw cookie", async () => {
  const { context } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors })
  runtime.context = async () => context
  try {
    const flow = await runtime.authorize("cookies")
    const form = new FormData()
    form.set("cookies", new Blob([JSON.stringify([{ name: "fixture_session", value: "synthetic-import", domain: "duck.ai", path: "/", secure: true, httpOnly: false }, { name: "__Host-fixture", value: "synthetic-host", domain: "duck.ai", path: "/", secure: true, httpOnly: false }])], { type: "application/json" }), "own-site.json")
    const origin = new URL(helperUrl(runtime)).origin
    const imported = await fetch(`${helperUrl(runtime)}/cookies`, { method: "POST", headers: { origin }, body: form })
    assert.equal(imported.status, 200)
    // Auto-discovery on import: the import response itself reports the
    // discovered models and the helper closes; no Confirm click/POST.
    assert.match(await imported.text(), /Discovered 2 enabled models/)
    const sessionPage = context.pages()[0]
    assert.equal(await sessionPage.evaluate(() => document.cookie.includes("fixture_session=synthetic-import") && document.cookie.includes("__Host-fixture=synthetic-host")), true)
    const credential = await flow.callback()
    assert.equal(runtime.helpers.size, 0)
    assert.equal(runtime.cachedCatalogue(credential.access).size, 2)
    assert.equal(JSON.stringify(credential).includes("synthetic-import"), false)
    assert.equal(credential.method, "cookies")
    assert.equal(credential.refresh, "browser:duckai")
  } finally { await runtime.dispose(); await context.close() }
})
test("inline cookie paste returns no URL and connects a mapped site from the passed paste", async () => {
  // Inline path (owner rule): the host passes the paste with the call, so
  // no helper server is started and no browser is opened for entry. The
  // fixture page is served by route interception; no live site is loaded.
  const { context } = await gemmaFixture({ picker: true })
  const runtime = new BrowserRuntime("gemma")
  runtime.context = async () => context
  try {
    const value = JSON.stringify([{ name: "fixture_session", value: "synthetic-inline", domain: "gemmaai.online", path: "/", secure: true, httpOnly: true, sameSite: "lax" }])
    const flow = await runtime.authorize("cookie-paste", value)
    assert.equal(flow.url, "")
    assert.equal(flow.method, "auto")
    assert.match(flow.instructions, /No helper page was opened/)
    assert.equal(runtime.helpers.size, 0)
    const credential = await flow.callback()
    assert.equal(credential.type, "success")
    assert.equal(credential.method, "cookie-paste")
    assert.equal(credential.refresh, "browser:gemma")
    assert.equal(typeof credential.access, "string")
    assert.equal(runtime.cachedCatalogue(credential.access).size, 2)
    assert.equal(JSON.stringify(credential).includes("synthetic-inline"), false)
    // The callback is the same single attempt: a second call returns the same credential.
    assert.deepEqual(await flow.callback(), credential)
    assert.equal(runtime.authorization, null)
  } finally { await runtime.dispose(); await context.close() }
})
test("invalid model never evicts an existing valid conversation at capacity", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, maxConversations: 1 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const first = await runtime.chatTurn(profile, { model, conversation_id: "valid", messages: [{ role: "user", content: "hello" }] })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    await assert.rejects(runtime.chatTurn(profile, { model: "missing", conversation_id: "bad", messages: [{ role: "user", content: "hello" }] }), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(entry.page.isClosed(), false)
    assert.equal(submissions.length, 1)
  } finally { await runtime.dispose(); await context.close() }
})
test("host bridge preserves identity across two turns and exposes close/list actions without history", async () => {
  const { context, submissions } = await fixture()
  const original = BrowserRuntime.prototype.context
  BrowserRuntime.prototype.context = async () => context
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const hooks = await defineBrowserProvider("duckai")({}, { selectors, timeoutMs: 20000, existingBrowser: false })
  const auth = { type: "oauth", access: newProfileId(), refresh: "browser:duckai" }
  try {
    const model = Object.keys(await hooks.provider.models({}, { auth }))[0]
    const loader = await hooks.auth.loader(async () => auth)
    const headers = { "x-maxrouter-conversation-id": "sdk-session" }
    const send = (messages) => loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", headers, body: JSON.stringify({ model, messages }) })
    const firstMessages = [{ role: "user", content: "first" }]
    const response = await send(firstMessages)
    assert.equal(response.status, 200)
    const first = await response.json()
    assert.equal(response.headers.get("x-maxrouter-conversation-id"), first.conversation_id)
    assert.equal(response.headers.get("x-multiverse-conversation-id"), null)
    const messages = [...firstMessages, first.choices[0].message, { role: "user", content: "next" }]
    const secondResponse = await send(messages)
    assert.equal(secondResponse.status, 200, await secondResponse.clone().text())
    const second = await secondResponse.json()
    assert.equal(second.conversation_id, first.conversation_id)
    assert.equal((await send(messages)).status, 200)
    assert.equal(submissions.length, 2)
    const listed = await hooks.auth.action("list-conversations", async () => auth)
    assert.equal(listed.conversations.length, 1)
    assert.deepEqual(Object.keys(listed.conversations[0]).sort(), ["agent", "id", "lastUsed", "model"])
    assert.equal((await hooks.auth.action("close-conversation", async () => auth, { conversationId: first.conversation_id })).ok, true)
    assert.equal((await send(messages)).status, 409)
    assert.equal(submissions.length, 2)
  } finally {
    await hooks.dispose()
    BrowserRuntime.prototype.context = original
    await context.close()
  }
})

test("Magpie Test-models probe shape (max_tokens: 16) reaches the browser instead of 400", async () => {
  // Reported in installed Magpie on Windows: discovery worked, but
  // "Test models" failed EVERY model with 400
  // BROWSER_UNSUPPORTED_PARAMETER. Magpie's Chat probe always sends
  // {"model","messages":[{"role":"user","content":"hi"}],"max_tokens":16}
  // (yetone/magpie internal/provider/test.go tinyBody); the bridge used to
  // reject any max_tokens before dispatch. The probe shape must now
  // complete through the loader exactly as the host sends it.
  const { context, submissions } = await fixture()
  const original = BrowserRuntime.prototype.context
  BrowserRuntime.prototype.context = async () => context
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const hooks = await defineBrowserProvider("duckai")({}, { selectors, timeoutMs: 20000, existingBrowser: false })
  const auth = { type: "oauth", access: newProfileId(), refresh: "browser:duckai" }
  try {
    const model = Object.keys(await hooks.provider.models({}, { auth }))[0]
    const loader = await hooks.auth.loader(async () => auth)
    const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], max_tokens: 16 })
    })
    assert.equal(response.status, 200, await response.clone().text())
    const result = await response.json()
    assert.equal(result.choices[0].message.content, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally {
    await hooks.dispose()
    BrowserRuntime.prototype.context = original
    await context.close()
  }
})

test("loader surfaces the staged UI wait and runtime stage, and never leaks raw browser text", async () => {
  // Round 3: Gemma's 502 carried only "BROWSER_UI_TIMEOUT. Check the
  // browser window..." so the failing wait was unidentifiable from Magpie.
  // A staged error must now name its wait and its runtime stage; an
  // unstaged Playwright TimeoutError must stay generic and must not leak
  // the selector/URL text it carries.
  const { context, submissions } = await fixture()
  const originalContext = BrowserRuntime.prototype.context
  const originalSendTurn = BrowserRuntime.prototype.sendTurn
  BrowserRuntime.prototype.context = async () => context
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const hooks = await defineBrowserProvider("duckai")({}, { selectors, timeoutMs: 20000, existingBrowser: false })
  const auth = { type: "oauth", access: newProfileId(), refresh: "browser:duckai" }
  try {
    const model = Object.keys(await hooks.provider.models({}, { auth }))[0]
    const loader = await hooks.auth.loader(async () => auth)
    const probe = (body) => loader.fetch("https://multiverse-browser.invalid/v1/chat/completions", { method: "POST", body: JSON.stringify(body) })
    BrowserRuntime.prototype.sendTurn = async () => { throw new Error("BROWSER_UI_TIMEOUT: composer-fill") }
    const staged = await probe({ model, messages: [{ role: "user", content: "hi" }], max_tokens: 16 })
    assert.equal(staged.status, 502)
    const stagedBody = await staged.json()
    assert.equal(stagedBody.error.code, "BROWSER_UI_TIMEOUT")
    assert.match(stagedBody.error.message, /BROWSER_UI_TIMEOUT: composer-fill stage send-and-wait ans=\d+ busy=\d+ err=\d+ btns=Send\|New_Chat(?: fp=[0-9a-f]{8})? state=lane\d+\/\d+,gate\d+,entries\d+,warm\d+,uncertain\d+,guardSaturated[01],pages\d+\./)
    assert.equal(submissions.length, 0)
    const raw = new Error("TimeoutError: locator('textarea#secret-selector') timed out at https://private.example/token")
    raw.name = "TimeoutError"
    BrowserRuntime.prototype.sendTurn = async () => { throw raw }
    const unstaged = await probe({ model, messages: [{ role: "user", content: "hi" }] })
    assert.equal(unstaged.status, 502)
    const unstagedBody = await unstaged.json()
    assert.equal(unstagedBody.error.code, "BROWSER_UI_TIMEOUT")
    assert.match(unstagedBody.error.message, /^BROWSER_UI_TIMEOUT: stage send-and-wait state=lane\d+\/\d+,gate\d+,entries\d+,warm\d+,uncertain\d+,guardSaturated[01],pages\d+\. No automatic retry was sent\. Check the bug monitor record for this exact code and stage before sending a new deliberate request\.$/)
    assert.ok(!JSON.stringify(unstagedBody).includes("secret-selector"))
    assert.ok(!JSON.stringify(unstagedBody).includes("private.example"))
  } finally {
    BrowserRuntime.prototype.sendTurn = originalSendTurn
    await hooks.dispose()
    BrowserRuntime.prototype.context = originalContext
    await context.close()
  }
})

test("loader banner composes outer stage, inner stage and layout counts", async () => {
  // Owner v0.1.4 banner: "BROWSER_LAYOUT_CHANGED: stage new-chat" hid
  // which control inside freshChat broke. The banner must now read
  // e.g. "stage new-chat inner send composer=1 send=0 ... viewport=..".
  const { context, submissions } = await fixture()
  const originalContext = BrowserRuntime.prototype.context
  const originalSendTurn = BrowserRuntime.prototype.sendTurn
  BrowserRuntime.prototype.context = async () => context
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const { layoutError } = await import("../../src/browser/ui.mjs")
  const hooks = await defineBrowserProvider("duckai")({}, { selectors, timeoutMs: 20000, existingBrowser: false })
  const auth = { type: "oauth", access: newProfileId(), refresh: "browser:duckai" }
  try {
    const model = Object.keys(await hooks.provider.models({}, { auth }))[0]
    const loader = await hooks.auth.loader(async () => auth)
    BrowserRuntime.prototype.sendTurn = async () => {
      const error = layoutError("send")
      Object.defineProperties(error, {
        layoutDetail: { value: "composer=1 send=0 new-chat=0 viewport=800x600", configurable: true }
      })
      throw error
    }
    const response = await loader.fetch("https://multiverse-browser.invalid/v1/chat/completions",
      { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.equal(body.error.code, "BROWSER_LAYOUT_CHANGED")
    assert.match(body.error.message,
      /BROWSER_LAYOUT_CHANGED: stage send-and-wait inner send composer=1 send=0 new-chat=0 viewport=800x600 ans=\d+ busy=\d+ err=\d+ btns=Send\|New_Chat(?: fp=[0-9a-f]{8})? state=lane\d+\/\d+,gate\d+,entries\d+,warm\d+,uncertain\d+,guardSaturated[01],pages\d+\./)
    assert.ok(!JSON.stringify(body).includes("#send"))
    assert.equal(submissions.length, 0)
  } finally {
    BrowserRuntime.prototype.sendTurn = originalSendTurn
    await hooks.dispose()
    BrowserRuntime.prototype.context = originalContext
    await context.close()
  }
})

test("privacy-preserving inspection produces unique live-DOM paths without submitting", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button aria-label="private-account-label" title="private-title">private-chat-title</button><div role="menuitemradio" aria-checked="true">private-model-label</div>')
      document.getElementById("prompt").value = "private-draft-value"
    })
    const rows = await page.locator(CONTROL_SELECTOR).evaluateAll(controlMetadata, ACTION_LABELS)
    assert.ok(rows.some((row) => row.hints.includes("send")))
    assert.ok(rows.some((row) => row.hints.includes("newChat")))
    assert.ok(rows.some((row) => row.role === "menuitemradio" && row.checked === "true"))
    assert.ok(!JSON.stringify(rows).includes("private-"))
    for (const row of rows) {
      assert.ok(row.path)
      assert.equal(await page.locator(row.path).count(), 1)
    }
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("delayed inspection captures newly opened menu without activating controls", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<div id="focus-menu" hidden><label>private-model-name<input type="radio" value="private-model-id" checked></label><div tabindex="0">private-option-name</div></div>')
      window.addEventListener("blur", () => document.getElementById("focus-menu").hidden = true)
      setTimeout(() => document.getElementById("focus-menu").hidden = false, 200)
    })
    const report = await captureControls(page, site, 1)
    assert.ok(report.controls.some((row) => row.tag === "input" && row.visible && row.checked === true))
    assert.ok(report.controls.some((row) => row.tag === "label" && row.visible))
    assert.ok(!JSON.stringify(report).includes("private-"))
    assert.equal(await page.locator("#focus-menu").isVisible(), true)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("visible disabled Stop permits one send, observes enabled generation, then completes when disabled", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate(() => {
      document.getElementById("busy").outerHTML = '<button id="busy" disabled>Stop</button>'
      document.getElementById("send").addEventListener("click", () => {
        document.getElementById("busy").disabled = false
        setTimeout(() => {
          document.getElementById("busy").hidden = false
          document.getElementById("busy").disabled = true
        }, 350)
      })
    })
    const text = await sendChat(page, site, selectors, { prompt: "fixture only", timeoutMs: 20000 })
    assert.equal(text, "Fixture answer")
    assert.equal(submissions.length, 1)
    assert.equal(await page.locator("#busy").isVisible(), true)
    assert.equal(await page.locator("#busy").isEnabled(), false)
  } finally { await context.close() }
})

test("an always-disabled Stop never supplies false completion evidence", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#busy").evaluate((node) => { node.outerHTML = '<button id="busy" disabled>Stop</button>' })
    // This test proves the no-terminal-evidence path: keep the
    // dispatched draft in the composer (the basic fixture now
    // clears it like a real site, which would legitimately serve
    // via the fast-completion leg instead).
    await page.evaluate(() => document.addEventListener("click", (event) => {
      if (event.target.id !== "send") return
      const draft = document.getElementById("prompt").value
      setTimeout(() => { document.getElementById("prompt").value = draft }, 0)
    }, true))
    await assert.rejects(sendChat(page, site, selectors, { prompt: "fixture only", timeoutMs: 12000 }), /BROWSER_RESPONSE_TIMEOUT/)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("inspection resolves deep and open-shadow controls", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      const host = document.createElement("section")
      body.append(host)
      host.attachShadow({ mode: "open" }).innerHTML = '<button aria-label="Send">shadow fixture</button>'
      let parent = body
      for (let depth = 0; depth < 32; depth++) {
        const child = document.createElement("div")
        parent.append(child)
        parent = child
      }
      parent.innerHTML = '<button>deep fixture</button>'
    })
    const rows = await page.locator(CONTROL_SELECTOR).evaluateAll(controlMetadata, ACTION_LABELS)
    assert.ok(rows.some((row) => row.rootKind === "shadow" && row.pathStatus === "complete"))
    assert.ok(rows.some((row) => row.path.split(" > ").length > 30))
    for (const row of rows) {
      assert.equal(row.connected, true)
      assert.equal(row.pathStatus, "complete")
      assert.equal(await page.locator(row.path).count(), 1)
    }

  } finally { await context.close() }
})

test("fresh public UI review excludes input values and redacts URL/email/UUID control labels", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<input value="private-cookie-value"><textarea>private-message</textarea><button aria-label="contact@example.test">https://example.test/token 12345678-1234-1234-1234-123456789012</button>')
    })
    const rows = await page.locator("button, textarea, input").evaluateAll(publicControlMetadata)
    const serialized = JSON.stringify(rows)
    for (const secret of ["private-cookie-value", "private-message", "contact@example.test", "example.test/token", "12345678-1234"]) assert.ok(!serialized.includes(secret))
    assert.ok(serialized.includes("[redacted]"))
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("G4F readiness uses visible observed sidebar New Conversation, not a hidden toolbar icon", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("body").evaluate(() => {
      document.getElementById("new").setAttribute("aria-label", "Start a new conversation")
      document.body.insertAdjacentHTML("beforeend", '<button class="new_convo_icon" hidden>New</button>')
    })
    const observed = { ...selectors, newChat: siteById("g4f").selectors.newChat }
    await assertReady(page, site, observed)
    await freshChat(page, site, observed)
    assert.equal(await page.locator(observed.newChat).count(), 1)
  } finally { await context.close() }
})

test("guest DOM probe dispatches once and exports response structure, not response text", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate(() => {
      document.getElementById("prompt").name = "user-prompt"
      const send = document.getElementById("send")
      send.type = "submit"
      send.setAttribute("aria-label", "Ask")
      const main = document.createElement("main")
      document.body.append(main)
      send.onclick = () => {
        window.recordSubmit({ prompt: document.getElementById("prompt").value })
        main.innerHTML = '<article data-message-author-role="assistant"><p>OK</p></article>'
      }
    })
    const result = await inspectOneGuestTurn(page, "duckai")
    assert.equal(result.dispatchAttempted, true)
    assert.equal(result.exactReplyObserved, true)
    assert.equal(result.liveChatVerified, false)
    assert.equal(submissions.length, 1)
    assert.ok(result.candidates.some((row) => row.attributes["data-message-author-role"] === "assistant"))
    assert.ok(!JSON.stringify(result).includes('"OK"'))
    assert.ok(!JSON.stringify(result).includes("Reply with"))
  } finally { await context.close() }
})

test("guest DOM research never dispatches through a disabled send control", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate(() => {
      document.getElementById("prompt").name = "user-prompt"
      const send = document.getElementById("send")
      send.type = "submit"
      send.setAttribute("aria-label", "Ask")
      send.disabled = true
    })
    const result = await inspectOneGuestTurn(page, "duckai")
    assert.equal(result.dispatchAttempted, false)
    assert.equal(result.status, "send-disabled-no-dispatch")
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("guest response metadata excludes arbitrary text, input values and long identifiers", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("body").evaluate((body) => body.insertAdjacentHTML("beforeend", '<main><article data-message-author-role="assistant" data-testid="0123456789abcdef0123456789abcdef"><p>private-response-not-exported</p></article></main>'))
    const result = await page.locator(CANDIDATE_SELECTOR).evaluateAll(summarizeGuestDOM)
    assert.ok(result.length > 0)
    assert.ok(!JSON.stringify(result).includes("private-response-not-exported"))
    assert.ok(!JSON.stringify(result).includes("0123456789abcdef"))
  } finally { await context.close() }
})

test("native model discovery waits for actual asynchronous DOM options without sending", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#models").evaluate((select) => {
      select.innerHTML = '<option value="" disabled>Loading</option>'
      select.setAttribute("aria-busy", "true")
      setTimeout(() => {
        select.innerHTML = '<option value="loaded">Loaded from UI</option><option value="locked" disabled>Locked</option>'
        select.setAttribute("aria-busy", "false")
      }, 250)
    })
    const models = await discoverModels(page, site, selectors)
    assert.deepEqual([...models.values()].map((row) => row.name), ["Loaded from UI"])
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("native disabled or permanently loading catalogue fails closed without fake current model", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#models").evaluate((select) => { select.disabled = true })
    await assert.rejects(discoverModels(page, site, selectors), /BROWSER_CATALOGUE_UNAVAILABLE/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

// G4F live shape 2026-12-10 (LOCAL fixture, not a live-provider claim): a
// gated fresh load shows #model with a single empty-value "Model: Default"
// option, and the catalogue populates behind the language gate only after
// ~25-27 s. Discovery must read live options only and fail closed on the
// gated shape instead of inventing a model.
async function g4fFixture() {
  const g4f = siteById("g4f")
  const context = await browser.newContext()
  await context.route("**/*", (route) => {
    if (route.request().url() === g4f.url) return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
  <button aria-label="Start a new conversation">New Conversation</button>
  <textarea id="userInput"></textarea><button id="sendButton">Send</button>
  <select id="provider"><option value="fixture-provider" selected>Fixture provider</option></select><select id="model"><option value="">Model: Default</option></select>
  <div class="stop_generating stop_generating-hidden" role="region">Stop Generating</div>
  <section id="messages"></section>` })
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto(g4f.url)
  return { context, page }
}

test("g4f gated-load catalogue (single empty-value option) fails closed without inventing a model", async () => {
  const { context, page } = await g4fFixture()
  const g4f = siteById("g4f")
  try {
    // Waits the full bounded catalogue observation window (~30 s) before
    // failing closed; the gated load never populates inside this fixture.
    // Catalogue-only inspection (discoverUIModels): the chat map is
    // partial since the assistant selector was removed as disproven, so
    // discoverModels would fail on the missing map before reading the
    // catalogue. A missing assistant must not hide live catalogue facts.
    await assert.rejects(discoverUIModels(page, g4f, g4f.selectors), /BROWSER_CATALOGUE_EMPTY/)
  } finally { await context.close() }
})

test("g4f discovery reads populated live native options only, excluding disabled rows", async () => {
  const { context, page } = await g4fFixture()
  const g4f = siteById("g4f")
  try {
    await page.locator("#model").evaluate((select) => {
      setTimeout(() => {
        select.innerHTML = '<option value="auto">Auto (random public server) (default)</option><option value="srv_fixture:openai/gpt-oss-120b">groq:openai/gpt-oss-120b (743+)</option><option value="locked" disabled>Locked model</option>'
      }, 250)
    })
    const models = await discoverUIModels(page, g4f, g4f.selectors)
    assert.deepEqual([...models.values()].map((row) => row.name), ["Auto (random public server) (default)", "groq:openai/gpt-oss-120b (743+)"])
    assert.deepEqual([...models.values()].map((row) => row.value), ["auto", "srv_fixture:openai/gpt-oss-120b"])
    assert.deepEqual([...models.values()].map((row) => row.scope.provider), ["fixture-provider", "fixture-provider"])
    assert.equal(models.catalogue.scope.provider, "fixture-provider")
  } finally { await context.close() }
})

test("text-identity model picker reads real labels, excludes mapped upgrade rows and avoids reselecting current choice", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#text-picker", modelOptions: '[role="menuitem"]:not(:has-text("Upgrade"))', modelIdAttribute: "text" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="text-picker">Model A</button><section id="text-options" hidden><div role="menuitem"><div>Model A</div><div>Basic</div></div><div role="menuitem"><div>Model B</div><div>Other</div></div><div role="menuitem"><div>Paid model</div><div>Upgrade</div></div></section>')
      window.selectionClicks = 0
      document.getElementById("text-picker").onclick = () => document.getElementById("text-options").hidden = false
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("text-options").hidden = true })
      document.querySelectorAll('[role="menuitem"]').forEach((option) => option.onclick = () => {
        window.selectionClicks++
        document.getElementById("text-picker").textContent = option.innerText.split("\n")[0]
        document.getElementById("text-options").hidden = true
      })
    })
    const models = await discoverModels(page, site, custom)
    assert.deepEqual([...models.values()].map((model) => model.name), ["Model A", "Model B"])
    await selectModel(page, custom, [...models.values()][0])
    assert.equal(await page.evaluate(() => window.selectionClicks), 0)
    await selectModel(page, custom, [...models.values()][1])
    assert.equal(await page.locator("#text-picker").innerText(), "Model B")
    assert.equal(await page.evaluate(() => window.selectionClicks), 1)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("text-identity picker rejects duplicate displayed names even with different descriptions", async () => {
  const { context, page } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#text-picker", modelOptions: '[role="menuitem"]', modelIdAttribute: "text" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="text-picker">Open</button><section id="text-options" hidden><div role="menuitem"><div>Same</div><div>One</div></div><div role="menuitem"><div>Same</div><div>Two</div></div></section>')
      document.getElementById("text-picker").onclick = () => document.getElementById("text-options").hidden = false
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("text-options").hidden = true })
    })
    await assert.rejects(discoverModels(page, site, custom), /BROWSER_CATALOGUE_AMBIGUOUS/)
  } finally { await context.close() }
})

test("virtualized picker without aria-setsize collects all rows in real Chromium; pre-filled filter fails incomplete", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#virt-trigger",
    modelOptions: 'button[role="menuitemradio"]', modelIdAttribute: "data-testid" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="virt-trigger" aria-expanded="false">Model A</button>' +
        '<div id="virt-menu" role="menu" hidden style="overflow-y:auto;height:64px;width:240px;position:relative">' +
        '<div id="virt-spacer" style="height:128px"></div></div>')
      const menu = document.getElementById("virt-menu")
      const names = ["Model A", "Model B", "Model C", "Model D"]
      let checked = 0
      const render = () => {
        menu.querySelectorAll("button").forEach((node) => node.remove())
        const start = Math.min(2, Math.floor(menu.scrollTop / 32))
        for (let i = start; i < start + 2; i++) {
          const option = document.createElement("button")
          option.setAttribute("role", "menuitemradio")
          option.setAttribute("data-testid", `virt-${i}`)
          option.setAttribute("aria-checked", String(i === checked))
          option.textContent = names[i]
          option.style.cssText = `position:absolute;top:${i * 32}px;left:0;height:32px;width:200px`
          option.onclick = () => {
            checked = i
            document.getElementById("virt-trigger").textContent = names[i]
            menu.hidden = true
            document.getElementById("virt-trigger").setAttribute("aria-expanded", "false")
          }
          menu.append(option)
        }
      }
      menu.addEventListener("scroll", render)
      render()
      document.getElementById("virt-trigger").onclick = () => {
        menu.hidden = false
        document.getElementById("virt-trigger").setAttribute("aria-expanded", "true")
        render()
      }
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          menu.hidden = true
          document.getElementById("virt-trigger").setAttribute("aria-expanded", "false")
        }
      })
      document.getElementById("prompt").value = "draft "
    })
    await page.locator("#virt-trigger").click()
    const probe = await probePickerWindow(page, custom)
    assert.equal(probe.scrollable, true)
    assert.equal(probe.setSize, null)
    assert.ok(probe.windowSignals.includes("spacer"))
    const models = await discoverUIModels(page, site, custom)
    assert.deepEqual([...models.values()].map((model) => model.name),
      ["Model A", "Model B", "Model C", "Model D"])
    assert.ok([...models.keys()].every((id) => /^ui2-[0-9a-f]{32}$/.test(id)))
    assert.equal(await page.locator("#prompt").inputValue(), "draft ")
    assert.equal(await page.locator("#virt-menu").evaluate((menu) => menu.scrollTop), 0)
    await selectModel(page, custom, [...models.values()][3])
    assert.equal(await page.locator("#virt-trigger").innerText(), "Model D")
    // Pre-filled type-to-filter: incomplete, never typed into or cleared.
    await page.locator("#virt-menu").evaluate((menu) => {
      const filter = document.createElement("input")
      filter.type = "search"; filter.value = "mod"; filter.id = "virt-filter"
      menu.prepend(filter)
    })
    await assert.rejects(discoverUIModels(page, site, custom), /BROWSER_CATALOGUE_INCOMPLETE/)
    assert.equal(await page.locator("#virt-filter").inputValue(), "mod")
    assert.equal(await page.locator("#prompt").inputValue(), "draft ")
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("identical native model values and full labels are deduplicated, not confused with conflicting IDs", async () => {
  const { context, page } = await fixture()
  try {
    await page.locator("#models").evaluate((select) => select.insertAdjacentHTML("beforeend", '<optgroup label="Popular"><option value="a">Model A</option></optgroup>'))
    const models = await discoverModels(page, site, selectors)
    assert.equal(models.size, 2)
    await selectModel(page, selectors, [...models.values()][0])
    assert.equal(await page.locator("#models").inputValue(), "a")
    await page.locator("#models").evaluate((select) => select.insertAdjacentHTML("beforeend", '<option value="a">Different model</option>'))
    await assert.rejects(discoverModels(page, site, selectors), /BROWSER_CATALOGUE_AMBIGUOUS/)
  } finally { await context.close() }
})

test("runtime preparation seam exercises the exact flow without filling or submitting", async () => {
  const { context, page, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  runtime.sendTurn = async () => { throw new Error("BROWSER_RESEARCH_NO_DISPATCH") }
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    await assert.rejects(runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "not sent" }] }), (error) => {
      assert.equal(error.browserStage, "send-and-wait")
      assert.equal(error.dispatchAttempted, false)
      assert.deepEqual(Object.keys(error), [])
      return error.message === "BROWSER_RESEARCH_NO_DISPATCH"
    })
    assert.equal(submissions.length, 0)
    assert.equal(await page.locator("#prompt").inputValue(), "")
    assert.equal(runtime.pool(profile).entries.size, 0)
  } finally { await runtime.dispose(); await context.close() }
})

test("uncertain runtime failure records only stage and dispatch flag, without retry", async () => {
  const { context, submissions } = await fixture({ neverDone: true })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 12000, turnTimeoutMs: 180000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const request = { model, messages: [{ role: "user", content: "one attempt" }] }
    await assert.rejects(runtime.chatTurn(profile, request), (error) => {
      assert.equal(error.browserStage, "send-and-wait")
      assert.equal(error.dispatchAttempted, true)
      return /BROWSER_RESPONSE_TIMEOUT/.test(error.message)
    })
    await assert.rejects(runtime.chatTurn(profile, request), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(submissions.length, 1)
  } finally { await runtime.dispose(); await context.close() }
})

test("public navigation review exports only observed safe same-origin static paths and never clicks", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => body.insertAdjacentHTML("beforeend", `
      <a href="/chat">AI Chat</a><a href="/auth/google">Continue with Google</a>
      <a href="/chat?token=private">Chat</a><a href="/chat#private">Chat</a>
      <a href="/chat/12345678-1234-1234-1234-123456789abc">Chat</a>
      <a href="https://example.com/auth">Log in</a><a href="/billing">Start free trial</a>`))
    const before = page.url()
    const result = await reviewPublicNavigation(page)
    assert.deepEqual(result.links, [{ label: "AI Chat", path: "/chat" }, { label: "Continue with Google", path: "/auth/google" }])
    assert.equal(page.url(), before)
    assert.equal(JSON.stringify(result).includes("private"), false)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("repeated catalogue reads wait for asynchronous Escape dismissal before reopening", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#animated-picker", modelOptions: '[role="menuitem"]', modelIdAttribute: "data-model-id" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="animated-picker">Models</button><section id="animated-options" hidden><button role="menuitem" data-model-id="one">Model A</button></section>')
      const menu = document.getElementById("animated-options")
      let closing = false
      document.getElementById("animated-picker").onclick = () => { if (!closing) menu.hidden = !menu.hidden }
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return
        closing = true
        setTimeout(() => { menu.hidden = true; closing = false }, 200)
      })
    })
    const first = await discoverModels(page, site, custom)
    assert.equal(await page.locator("#animated-options").isVisible(), false)
    const second = await discoverModels(page, site, custom)
    assert.deepEqual([...second], [...first])
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("an error appearing after the loop's error check still blocks final success", async () => {
  const { context, page, submissions } = await fixture()
  const locator = page.locator.bind(page)
  let exposed = false
  page.locator = (selector, ...args) => {
    const result = locator(selector, ...args)
    if (selector !== selectors.error) return result
    return { filter: (options) => ({ count: async () => {
      const count = await result.filter(options).count()
      // Simulate a site's completion render landing between the driver's
      // initial error observation and its subsequent answer observation.
      if (!exposed && !count && submissions.length && await locator(".answer").count() && !await locator("#busy").isVisible()) {
        exposed = true
        await result.evaluate((node) => { node.hidden = false })
      }
      return count
    } }) }
  }
  try {
    await assert.rejects(sendChat(page, site, selectors, { prompt: "one message", timeoutMs: 20000 }), /BROWSER_SITE_ERROR/)
    assert.equal(exposed, true)
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("read-only UI catalogue does not relax full chat mapping and rejects a different origin", async () => {
  const { context, page, submissions } = await fixture()
  const partial = { composer: selectors.composer, modelSelect: selectors.modelSelect }
  try {
    const models = await discoverUIModels(page, site, partial)
    assert.equal(models.size, 2)
    await assert.rejects(discoverModels(page, site, partial), /BROWSER_MAPPING_REQUIRED/)
    await assert.rejects(discoverUIModels(page, siteById("gemma"), partial), /BROWSER_LOGIN_REQUIRED/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("Duck.ai checked radio discovery and idle new-chat never send or reselect", async () => {
  const { inspectDuckAIUI } = await import("../../scripts/review-duckai-ui.mjs")
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => {
      body.innerHTML = `<textarea name="user-prompt"></textarea><button type="submit" aria-label="Ask" disabled></button>
      <button id="fresh">New ChatCTRL + ⇧ + O</button><button data-testid="model-picker-button">Models</button>
      <button aria-label="Stop generating" disabled hidden></button>
      <section id="duck-models" hidden><button role="menuitemradio" aria-checked="true" data-testid="model-picker-row-a">Model A</button>
      <button role="menuitemradio" aria-checked="false" data-testid="model-picker-row-b">Model B</button>
      <button role="menuitemradio" aria-disabled="true" data-testid="model-picker-row-paid">Paid</button></section>`
      window.optionClicks = 0; window.newChats = 0
      document.getElementById("fresh").onclick = () => window.newChats++
      document.querySelector('[data-testid="model-picker-button"]').onclick = () => document.getElementById("duck-models").hidden = false
      document.querySelectorAll('[role="menuitemradio"]').forEach((node) => node.onclick = () => window.optionClicks++)
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("duck-models").hidden = true })
    })
    const result = await inspectDuckAIUI(page)
    assert.equal(result.modelCount, 2)
    assert.equal(result.sameRepeatedCatalogue, true)
    assert.equal(result.dispatchAttempted, false)
    assert.equal(result.assistantMappingVerified, false)
    assert.equal(result.composerEmptyAfterNewChat, true)
    assert.equal(result.stage, "catalogue-current-choice-new-chat-no-dispatch")
    assert.equal(await page.evaluate(() => window.optionClicks), 0)
    assert.equal(await page.evaluate(() => window.newChats), 1)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("continuation refuses to switch an unchecked Duck.ai radio model and never clicks it", async () => {
  const { context, page } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#radio-picker", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="radio-picker">Models</button><section id="radio-options" hidden><button role="menuitemradio" data-testid="a" aria-checked="false">A</button><button role="menuitemradio" data-testid="b" aria-checked="true">B</button></section>')
      window.modelClicks = 0
      document.getElementById("radio-picker").onclick = () => document.getElementById("radio-options").hidden = false
      document.querySelectorAll('[role="menuitemradio"]').forEach((option) => option.onclick = () => window.modelClicks++)
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("radio-options").hidden = true })
    })
    const models = await discoverModels(page, site, custom)
    await assert.rejects(selectModel(page, custom, [...models.values()][0], { preserveCurrent: true }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(await page.evaluate(() => window.modelClicks), 0)
    assert.equal(await page.locator("#radio-options").isVisible(), false)
    await selectModel(page, custom, [...models.values()][1], { preserveCurrent: true })
    assert.equal(await page.evaluate(() => window.modelClicks), 0)
  } finally { await context.close() }
})

test("radio-picker runtime continues the same tab without model clicks and rejects external model drift", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#runtime-radio", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid" }
  delete custom.modelSelect
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.body.insertAdjacentHTML("beforeend", '<button id="runtime-radio">Models</button><section id="runtime-options" hidden><button role="menuitemradio" data-testid="a" aria-checked="true">A</button><button role="menuitemradio" data-testid="b" aria-checked="false">B</button></section>')
      window.modelClicks = 0
      document.getElementById("runtime-radio").onclick = () => document.getElementById("runtime-options").hidden = false
      document.querySelectorAll('[role="menuitemradio"]').forEach((option) => option.onclick = () => {
        window.modelClicks++
        document.querySelectorAll('[role="menuitemradio"]').forEach((node) => node.setAttribute("aria-checked", String(node === option)))
        document.getElementById("runtime-options").hidden = true
      })
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("runtime-options").hidden = true })
    })
  })
  await page.reload()
  const runtime = new BrowserRuntime("duckai", { selectors: custom, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages })
    const active = runtime.pool(profile).entries.get(first.conversationId).page
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "second" })
    const second = await runtime.chatTurn(profile, { model, conversation_id: first.conversationId, messages })
    assert.equal(first.conversationId, second.conversationId)
    assert.equal(runtime.pool(profile).entries.get(first.conversationId).page, active)
    assert.equal(await active.evaluate(() => window.modelClicks), 0)
    assert.equal(submissions.length, 2)
    assert.equal(submissions[1].prompt.includes("first"), false)
    await active.locator('[role="menuitemradio"]').evaluateAll((options) => options.forEach((node) => node.setAttribute("aria-checked", String(node.dataset.testid === "b"))))
    messages.push({ role: "assistant", content: second.text }, { role: "user", content: "third must not send" })
    await assert.rejects(runtime.chatTurn(profile, { model, conversation_id: first.conversationId, messages }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 2)
  } finally { await runtime.dispose(); await context.close() }
})

test("new live-flow runner proves runtime same-tab continuation and cached retry on a local Gemma-shaped fixture", async () => {
  const { runLiveFlow, LIVE_FLOW_PROMPT } = await import("../../scripts/review-live-flow.mjs")
  const context = await browser.newContext()
  const submitted = []
  await context.exposeBinding("recordTest", (_source, value) => submitted.push(value))
  await context.route("**/*", (route) => route.request().url() === siteById("gemma").url
    ? route.fulfill({ contentType: "text/html", body: `<!doctype html><button aria-label="Start a new chat from the sidebar">New chat</button>
    <textarea></textarea><button aria-label="Send message">Send</button><button aria-label="Stop" hidden>Stop</button>
    <button aria-haspopup="menu">Model A</button><section id="options" hidden><div role="menuitem"><div>Model A</div><div>Basic</div></div><div role="menuitem"><div>Paid model</div><span class="upgrade-badge">UPGRADE</span></div></section><main></main>
    <script>
      document.querySelector('[aria-haspopup="menu"]').onclick=()=>document.getElementById('options').hidden=false;
      document.addEventListener('keydown',e=>{if(e.key==='Escape')document.getElementById('options').hidden=true});
      document.querySelector('[aria-label="Start a new chat from the sidebar"]').onclick=()=>document.querySelector('main').replaceChildren();
      document.querySelector('[aria-label="Send message"]').onclick=()=>{
        window.recordTest(document.querySelector('textarea').value);
        document.querySelector('[aria-label="Stop"]').hidden=false;
        const echo=document.createElement('div');echo.className='user-echo';echo.textContent=document.querySelector('textarea').value;document.querySelector('main').append(echo);document.querySelector('textarea').value='';
        setTimeout(()=>{
          const reasoning=document.createElement('div');reasoning.className='chat-markdown border-l text-muted-foreground';reasoning.textContent='Fixture reasoning, not the answer';document.querySelector('main').append(reasoning);
          const a=document.createElement('div');a.className='chat-markdown bg-transparent text-foreground';a.textContent='DONE';document.querySelector('main').append(a);document.querySelector('[aria-label="Stop"]').hidden=true},300)
      };
    </script>` }) : route.abort())
  try {
    const result = await runLiveFlow(context, "gemma")
    assert.equal(result.stage, "runtime-two-turn-flow-completed")
    assert.equal(result.firstExactExpected, true)
    assert.equal(result.followUpExactExpected, true)
    assert.equal(result.sameConversationId, true)
    assert.equal(result.sameTab, true)
    assert.equal(result.cachedWithoutDispatch, true)
    assert.equal(result.dispatchCount, 2)
    assert.equal(result.liveChatVerified, false)
    assert.equal(submitted.length, 2)
    assert.equal(submitted[0].includes(LIVE_FLOW_PROMPT), true)
    assert.equal(submitted[1].includes(LIVE_FLOW_PROMPT), false)
  } finally { await context.close() }
})

test("T3 error selector surfaces the observed hCaptcha alert", async () => {
  // Live 2026-12-10, corrected re-run (load #4 + send #3, user-authorized
  // 22:10): ~60 s after send the app rendered a red div[role="alert"]
  // whose text is a raw JS stack trace starting "HcaptchaRenderTimeoutError
  // … getHcaptchaToken … doChatFetchRequest" — the chat request waits for
  // an hCaptcha token that cannot render in this headless VM, times out,
  // and the exception surfaces as the chat error; no chat POST was ever
  // sent. ONE SIGHTING ONLY. The fixture reproduces the observed
  // structure (role + stack-trace text, no hashed class pinned) alongside
  // the user echo, which must NOT match the error selector.
  const t3 = siteById("t3-chat")
  const context = await browser.newContext()
  await context.route("**/*", (route) => route.request().url() === t3.url
    ? route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
    <textarea id="chat-input"></textarea><button type="submit" aria-label="Send message">Send</button><a href="/">New Chat</a>
    <form><div class="prose"><p>Reply with exactly: OK</p></div></form>
    <div role="alert">HcaptchaRenderTimeoutError: at orElse (...) at getHcaptchaToken (...) at doChatFetchRequest (...)</div>` }) : route.abort())
  try {
    const page = await context.newPage()
    await page.goto(t3.url)
    // The exact gate sendChat applies: a visible error is
    // BROWSER_SITE_ERROR, never an assistant success.
    const alert = page.locator(t3.selectors.error).filter({ visible: true })
    assert.equal(await alert.count(), 1)
    assert.match(await alert.first().innerText(), /HcaptchaRenderTimeoutError/)
    assert.match(await alert.first().innerText(), /getHcaptchaToken/)
    assert.match(await alert.first().innerText(), /doChatFetchRequest/)
    // The user echo is not an error, and the gate is visibility-scoped.
    assert.equal(await page.locator("form > div.prose > p").count(), 1)
    await alert.first().evaluate((node) => { node.hidden = true })
    assert.equal(await page.locator(t3.selectors.error).filter({ visible: true }).count(), 0)
  } finally { await context.close() }
})

test("terminal state must persist with stable text; a brief Stop gap cannot return a partial answer", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#send").evaluate((send) => {
      send.onclick = () => {
        window.recordSubmit({ prompt: document.getElementById("prompt").value })
        const busy = document.getElementById("busy")
        busy.hidden = false
        const echo = document.createElement("div"); echo.className = "user-echo"; echo.textContent = document.getElementById("prompt").value; document.getElementById("answers").append(echo); document.getElementById("prompt").value = ""
        const answer = document.createElement("div"); answer.className = "answer"; answer.textContent = "Partial"; document.getElementById("answers").append(answer)
        setTimeout(() => { busy.hidden = true }, 200)
        setTimeout(() => { busy.hidden = false }, 350)
        setTimeout(() => { answer.textContent = "Full final answer"; busy.hidden = true }, 550)
      }
    })
    const answer = await sendChat(page, site, selectors, { prompt: "one turn", timeoutMs: 20000 })
    assert.equal(answer, "Full final answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("delayed stale history after New Chat falls back to a truly empty home page", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#new").evaluate((node) => { node.onclick = () => setTimeout(() => {
      document.getElementById("answers").innerHTML = '<div class="answer">Old restored history</div>'
    }, 150) })
    await freshChat(page, site, selectors, { settleTimeoutMs: 1500 })
    // The settle guard caught the restored history; the one bounded
    // home navigation then proved a truly empty chat. No picker was
    // opened on the unready view and nothing was sent.
    assert.equal(await page.locator(".answer").count(), 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("Arena access-gate probe fills only the reviewed composer without sending", async () => {
  const { inspectAccessGate } = await import("../../scripts/review-access-gates.mjs")
  const context = await browser.newContext()
  const sends = []
  await context.exposeBinding("recordSend", () => sends.push(true))
  await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><div role="textbox" contenteditable="true" aria-label="Ask anything…" style="min-height:30px"></div><button onclick="window.recordSend()" aria-label="Send message">Send</button><button>Log in</button>' }))
  try {
    const page = await context.newPage()
    await page.goto(siteById("arena").url)
    const result = await inspectAccessGate(page, "arena")
    assert.equal(result.stage, "arena-composer-filled-not-submitted")
    assert.equal(result.dispatchCount, 0)
    assert.equal(result.liveChatVerified, false)
    assert.equal(sends.length, 0)
    assert.equal(result.controls.some((row) => row.attributes["aria-label"] === "Send message"), true)
  } finally { await context.close() }
})

test("debounced Send enablement is observed without a disabled click or duplicate dispatch", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#prompt").evaluate((input) => {
      document.getElementById("send").disabled = true
      input.addEventListener("input", () => setTimeout(() => { document.getElementById("send").disabled = false }, 200))
    })
    const answer = await sendChat(page, site, selectors, { prompt: "one turn", timeoutMs: 20000 })
    assert.equal(answer, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("a covering website overlay blocks UI interaction without force, removal or dispatch", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) => body.insertAdjacentHTML("beforeend", '<div id="site-overlay" style="position:fixed;inset:0;background:white;z-index:9999">Site gate</div>'))
    await assert.rejects(clickUIControl(page.locator("#new"), { timeoutMs: 500 }), /BROWSER_CONTROL_OBSTRUCTED/)
    assert.equal(await page.locator("#site-overlay").isVisible(), true)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("an already-open reviewed model picker is read, not toggled closed", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#open-picker", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-testid" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="open-picker" aria-expanded="true" aria-controls="open-options">Models</button><section id="open-options" role="menu"><button role="menuitemradio" data-testid="a" aria-checked="true">A</button></section>')
      window.triggerClicks = 0
      const trigger = document.getElementById("open-picker"), menu = document.getElementById("open-options")
      trigger.onclick = () => { window.triggerClicks++; menu.hidden = !menu.hidden; trigger.setAttribute("aria-expanded", String(!menu.hidden)) }
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") { menu.hidden = true; trigger.setAttribute("aria-expanded", "false") } })
    })
    const models = await discoverModels(page, site, custom)
    assert.equal(models.size, 1)
    assert.equal(await page.evaluate(() => window.triggerClicks), 0)
    assert.equal(await page.locator("#open-options").isVisible(), false)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

async function duckDiagnosticFixture({ acceptSelection = true, gate = false } = {}) {
  const context = await browser.newContext()
  const submissions = []
  await context.exposeBinding("recordDuckSend", (_source, value) => submissions.push(value))
  await context.route("**/*", (route) => route.request().url() === site.url ? route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
    <textarea name="user-prompt"></textarea><button type="submit" aria-label="Ask">Ask</button><button aria-label="Stop generating" hidden>Stop</button>
    <button data-testid="model-picker-button">Models</button><section id="choices" hidden>
      <button role="menuitemradio" aria-checked="true" data-testid="default">Default</button>
      <button role="menuitemradio" aria-checked="false" data-testid="model-picker-row-mistral-small-2603"><div>Mistral Small 4</div><div>Description is not the name</div><span hidden>private-hidden-label</span></button>
      <button role="menuitemradio" aria-disabled="true" data-testid="paid">Paid</button>
    </section><div role="alert" ${gate ? "" : "hidden"}>Rate limit reached for private-secret-account</div><main></main>
    <script>
      const choices = document.getElementById('choices');
      document.querySelector('[data-testid="model-picker-button"]').onclick=()=>choices.hidden=false;
      document.addEventListener('keydown',e=>{if(e.key==='Escape')choices.hidden=true});
      document.querySelectorAll('[role="menuitemradio"]').forEach(option=>option.onclick=()=>{
        if (${acceptSelection}) document.querySelectorAll('[role="menuitemradio"]').forEach(n=>n.setAttribute('aria-checked',String(n===option)));
        choices.hidden=true;
      });
      document.querySelector('[aria-label="Ask"]').onclick=()=>{
        window.recordDuckSend(document.querySelector('textarea').value);
        document.querySelector('[aria-label="Stop generating"]').hidden=false;
        setTimeout(()=>{const a=document.createElement('div');a.dataset.testid='assistant-message';a.innerHTML='<p>PING</p>';document.querySelector('main').append(a);document.querySelector('[aria-label="Stop generating"]').hidden=true},300);
      };
    </script>` }) : route.abort())
  const page = await context.newPage()
  await page.goto(site.url)
  return { context, page, submissions }
}
test("focused Duck diagnostic proves checked choice, clean visible model name and exactly one new send", async () => {
  const { inspectDuckDiagnostic, DUCK_DIAGNOSTIC_PROMPT } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const { context, page, submissions } = await duckDiagnosticFixture()
  try {
    const report = await inspectDuckDiagnostic(page)
    assert.equal(report.selectionConfirmed, true)
    assert.equal(report.selectedUiLabel, "Mistral Small 4")
    assert.equal(report.dispatchCount, 1)
    assert.equal(report.exactReplyObserved, true)
    assert.equal(report.liveChatVerified, false)
    assert.deepEqual(submissions, [DUCK_DIAGNOSTIC_PROMPT])
    assert.equal(JSON.stringify(report).includes("private-hidden-label"), false)
  } finally { await context.close() }
})
test("focused Duck diagnostic refuses unconfirmed model selection before filling or sending", async () => {
  const { inspectDuckDiagnostic } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const { context, page, submissions } = await duckDiagnosticFixture({ acceptSelection: false })
  const report = { id: "duckai", liveChatVerified: false, dispatchCount: 0 }
  try {
    await assert.rejects(inspectDuckDiagnostic(page, report), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(report.dispatchCount, 0)
    assert.equal(await page.locator("textarea").inputValue(), "")
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})
test("Duck visible-notice diagnosis exposes only bounded flags and stops before quota-gated submission", async () => {
  const { inspectDuckDiagnostic } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const { context, page, submissions } = await duckDiagnosticFixture({ gate: true })
  const report = { id: "duckai", liveChatVerified: false, dispatchCount: 0 }
  try {
    await assert.rejects(inspectDuckDiagnostic(page, report), /BROWSER_RESEARCH_GATE_STOP/)
    assert.equal(report.dispatchCount, 0)
    assert.equal(report.notices.some((row) => row.limitHint), true)
    assert.equal(JSON.stringify(report).includes("private-secret-account"), false)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("Duck diagnostic prepare mode records selection but never fills or submits", async () => {
  const { inspectDuckDiagnostic } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const { context, page, submissions } = await duckDiagnosticFixture()
  const phases = []
  try {
    const report = await inspectDuckDiagnostic(page, undefined, undefined, { preparationOnly: true, onProgress: (stage) => phases.push(stage) })
    assert.equal(report.stage, "selected-model-preparation-no-dispatch")
    assert.equal(report.selectionConfirmed, true)
    assert.equal(report.dispatchCount, 0)
    assert.equal(await page.locator("textarea").inputValue(), "")
    assert.equal(submissions.length, 0)
    assert.equal(phases.includes("dispatch-marked-before-click"), false)
  } finally { await context.close() }
})

test("text-identity selection does not assume an ignored option click changed the model", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#ignored-trigger", modelOptions: '[role="menuitem"]', modelIdAttribute: "text" }
  try {
    await page.locator("body").evaluate((body) => {
      body.insertAdjacentHTML("beforeend", '<button id="ignored-trigger">A</button><section id="ignored-menu" hidden><div role="menuitem">A</div><div role="menuitem">B</div></section>')
      document.getElementById("ignored-trigger").onclick = () => document.getElementById("ignored-menu").hidden = false
      document.querySelectorAll('[role="menuitem"]').forEach((node) => node.onclick = () => document.getElementById("ignored-menu").hidden = true)
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("ignored-menu").hidden = true })
    })
    const models = await discoverModels(page, site, custom)
    await assert.rejects(selectModel(page, custom, [...models.values()][1]), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(await page.locator("#ignored-trigger").innerText(), "A")
    assert.equal(await page.locator("#ignored-menu").isVisible(), false)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("two checked model radios are rejected as ambiguous before any model activation or Send", async () => {
  const { inspectDuckDiagnostic } = await import("../../scripts/review-duckai-diagnostic.mjs")
  const { context, page, submissions } = await duckDiagnosticFixture()
  const report = { id: "duckai", liveChatVerified: false, dispatchCount: 0 }
  try {
    await page.locator('[data-testid="model-picker-row-mistral-small-2603"]').evaluate((node) => node.setAttribute("aria-checked", "true"))
    await assert.rejects(inspectDuckDiagnostic(page, report), /BROWSER_CATALOGUE_AMBIGUOUS/)
    assert.equal(report.dispatchCount, 0)
    assert.equal(await page.locator("textarea").inputValue(), "")
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("composer input revealing a site error stops before Send even if Send is already enabled", async () => {
  const { context, page, submissions } = await fixture()
  let attempted = 0
  try {
    await page.locator("#prompt").evaluate((input) => input.addEventListener("input", () => { document.getElementById("error").hidden = false }))
    await assert.rejects(sendChat(page, site, selectors, { prompt: "one turn", onSubmit: () => attempted++ }), /BROWSER_SITE_ERROR/)
    assert.equal(attempted, 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("history restored by composer input stops before Send instead of appending to a changed thread", async () => {
  const { context, page, submissions } = await fixture()
  let attempted = 0
  try {
    await page.locator("#prompt").evaluate((input) => input.addEventListener("input", () => { document.getElementById("answers").innerHTML = '<div class="answer">Restored old answer</div>' }))
    await assert.rejects(sendChat(page, site, selectors, { prompt: "one turn", onSubmit: () => attempted++ }), /BROWSER_CHAT_NOT_EMPTY/)
    assert.equal(attempted, 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("disappearing explicit Done resets completion settling even without a busy indicator", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("#send").evaluate((send) => {
      send.onclick = () => {
        window.recordSubmit({ prompt: document.getElementById("prompt").value })
        // User bubble: with busy unmapped and the composer retained,
        // the echo is the dispatch-bound evidence for serving.
        const echo = document.createElement("div"); echo.className = "user-echo"
        echo.textContent = document.getElementById("prompt").value
        document.getElementById("answers").append(echo)
        const answer = document.createElement("div")
        answer.className = "answer"
        answer.innerHTML = '<span class="text">Partial answer</span><span class="done" aria-label="Done"></span>'
        document.getElementById("answers").append(answer)
        const done = answer.querySelector(".done")
        done.style.cssText = "display:inline-block;width:10px;height:10px"
        setTimeout(() => { done.hidden = true; done.style.display = "none" }, 150)
        setTimeout(() => { done.hidden = false; done.style.display = "inline-block" }, 650)
        setTimeout(() => { answer.querySelector(".text").textContent = "Complete final answer" }, 800)
      }
    })
    const text = await sendChat(page, site, { ...selectors, busy: undefined, done: ".done" }, { prompt: "one turn", timeoutMs: 20000 })
    assert.equal(text, "Complete final answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("editing an older answer while preserving the last answer and count blocks a third turn", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "history-chain" })
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "second" })
    const second = await runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    await entry.page.locator(".answer").first().evaluate((node) => { node.textContent = "Edited older answer" })
    messages.push({ role: "assistant", content: second.text }, { role: "user", content: "third" })
    await assert.rejects(runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 2)
    assert.equal(entry.page.isClosed(), false)
  } finally { await runtime.dispose(); await context.close() }
})

test("same-count history replacement during input stops a follow-up before its Send", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "input-history" })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    await entry.page.locator("#prompt").evaluate((input) => input.addEventListener("input", () => { document.querySelector(".answer").textContent = "Different thread, same count" }))
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "second" })
    await assert.rejects(runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId }), (error) => {
      assert.match(error.message, /BROWSER_CONVERSATION_CONFLICT/)
      assert.equal(error.dispatchAttempted, false)
      return true
    })
    assert.equal(submissions.length, 1)
    assert.equal(entry.page.isClosed(), false)
  } finally { await runtime.dispose(); await context.close() }
})

test("history changed during generation is not accepted or cached, and uncertain follow-up is not replayed", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "generation-history" })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    await entry.page.locator("#send").evaluate((send) => send.addEventListener("click", () => { document.querySelector(".answer").textContent = "Different prior answer" }))
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "second" })
    const request = { model, messages, conversation_id: first.conversationId }
    await assert.rejects(runtime.chatTurn(profile, request), (error) => {
      assert.match(error.message, /BROWSER_CONVERSATION_CONFLICT/)
      assert.equal(error.dispatchAttempted, true)
      return true
    })
    assert.equal(submissions.length, 2)
    assert.equal(entry.page.isClosed(), false)
    // F10 quarantine: the dispatched-but-unaccepted turn keeps its
    // entry and tab as reconciliation evidence (retiring/closing
    // would destroy the only proof of whether it landed), marked
    // uncertain so no shape of retry can replay it.
    assert.equal(runtime.pool(profile).entries.size, 1)
    assert.equal(runtime.pool(profile).uncertain.size, 1)
    // Same-ID retry reconciles from evidence but the drifted prior
    // answer fails history proof inside reconciliation, so the
    // landed answer is refused as uncertain and never replayed;
    // the unscoped shape keeps the same uncertain guard.
    await assert.rejects(runtime.chatTurn(profile, request), /BROWSER_TURN_UNCERTAIN/)
    await assert.rejects(runtime.chatTurn(profile, { ...request, conversation_id: undefined }), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(submissions.length, 2)
  } finally { await runtime.dispose(); await context.close() }
})

test("unchanged three-turn history keeps one conversation tab and ID, sends only new turns, and caches the third retry", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first question" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "three-turn-history" })
    const originalPage = runtime.pool(profile).entries.get(first.conversationId).page
    let previous = first
    for (const question of ["second question", "third question"]) {
      messages.push({ role: "assistant", content: previous.text }, { role: "user", content: question })
      previous = await runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId })
      assert.equal(previous.conversationId, first.conversationId)
    }
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    assert.equal(entry.page, originalPage)
    assert.equal(entry.answerHashes.length, 3)
    assert.equal(submissions.length, 3)
    assert.equal(context.pages().length, 2) // anchor/catalogue plus the one conversation tab
    assert.ok(submissions[2].prompt.includes("third question"))
    assert.ok(!submissions[2].prompt.includes("first question"))
    assert.ok(!submissions[2].prompt.includes("second question"))
    const retry = await runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId })
    assert.equal(retry.cached, true)
    assert.equal(retry.text, previous.text)
    assert.equal(submissions.length, 3)
  } finally { await runtime.dispose(); await context.close() }
})


// The fixtures below exercise each provider's registration/origin/config path,
// not its live website or real sign-in. All outbound requests stay intercepted.
for (const siteId of ["duckai", "g4f", "askai", "t3-chat", "gemma", "infinall", "arena"]) {
  test(`${siteId}: synthetic browser confirmation, model refresh and exact two-turn runtime flow`, async () => {
    const targetSite = siteById(siteId)
    const { context, submissions } = await fixture({}, targetSite)
    const runtime = new BrowserRuntime(siteId, { selectors: siteId === "g4f" ? g4fSelectors : selectors, timeoutMs: 20000,
      ...(siteId === "arena" ? { catalogueScope: { mode: "Chat", modality: "Text" } } : {}) })
    runtime.context = async () => context
    if (siteId === "arena") {
      // Synthetic signed-in section evidence: even a plain stay must
      // verify the section in the visible UI before dispatch.
      const sectionFixture = createArenaSwitcherFixtureDom(
        { labels: { text: "Model A", code: "Model A" } })
      runtime.arenaSectionSwitcher = new ArenaSectionSwitcher({
        driver: sectionFixture.driver,
        sections: Object.fromEntries(ARENA_SECTIONS.map((section) => [
          section.id,
          { mapped: true, evidenceSource: "signed-in-owner-machine" }]))
      })
      // Round 3 lifecycle gate: structural empty-turn observation.
      runtime.arenaLifecycleObserver = async (context) => ({
        assistantBefore: context.assistantBefore,
        assistantCount: context.assistantBefore,
        dispatchState: "not-dispatched", termsDialog: false,
        generatingText: false,
        stopControl: { visible: false, enabled: false,
          opacityHidden: false },
        answerActions: { like: false, dislike: false, copy: false },
        followUpComposer: false, errorCount: 0, challenge: false,
        login: false, draftRetained: true })
    }
    try {
      const flow = await runtime.authorize("browser")
      const origin = new URL(helperUrl(runtime)).origin
      assert.equal((await fetch(helperUrl(runtime), { method: "POST", headers: { origin } })).status, 200)
      const credential = await flow.callback()
      assert.equal(credential.refresh, `browser:${siteId}`)
      const models = await runtime.models(credential.access)
      assert.equal(models.size, 2)
      assert.equal(submissions.length, 0) // confirmation/discovery never sends
      const model = [...models.keys()][0]
      const messages = [{ role: "user", content: "first question" }]
      const first = await runtime.chatTurn(credential.access, { model, messages, conversation_id: "per-site-fixture" })
      const page = runtime.pool(credential.access).entries.get(first.conversationId).page
      messages.push({ role: "assistant", content: first.text }, { role: "user", content: "next question" })
      const second = await runtime.chatTurn(credential.access, { model, messages, conversation_id: first.conversationId })
      assert.equal(second.conversationId, first.conversationId)
      assert.equal(runtime.pool(credential.access).entries.get(first.conversationId).page, page)
      assert.equal(submissions.length, 2)
      assert.ok(submissions[1].prompt.includes("next question"))
      assert.ok(!submissions[1].prompt.includes("first question"))
      assert.deepEqual([...await runtime.models(credential.access)].map(([id]) => id), [...models.keys()])
      const retry = await runtime.chatTurn(credential.access, { model, messages, conversation_id: first.conversationId })
      assert.equal(retry.cached, true)
      assert.equal(submissions.length, 2)
      assert.equal(context.pages().length, 2) // anchor/catalogue plus the conversation tab, every site
    } finally { await runtime.dispose(); await context.close() }
  })
}

test("arena: synthetic selectors without explicit catalogue scope fail confirmation as BROWSER_MAPPING_REQUIRED, zero submissions", async () => {
  // Complete selectors alone do not scope Arena identities: without an
  // explicit {mode, modality} catalogueScope, confirmation must refuse
  // precisely (409 BROWSER_MAPPING_REQUIRED) instead of discovering
  // unscoped models or reporting a generic not-ready. Nothing is sent.
  const { context, submissions } = await fixture({}, siteById("arena"))
  const runtime = new BrowserRuntime("arena", { selectors, timeoutMs: 20000 })
  const cataloguesBefore = runtime.catalogues.size
  runtime.context = async () => context
  try {
    const flow = await runtime.authorize("browser")
    const origin = new URL(helperUrl(runtime)).origin
    const response = await fetch(helperUrl(runtime), { method: "POST", headers: { origin } })
    assert.equal(response.status, 409)
    assert.match(await response.text(), /BROWSER_MAPPING_REQUIRED/)
    assert.equal(submissions.length, 0)
    assert.equal(runtime.catalogues.size, cataloguesBefore)
  } finally { await runtime.dispose(); await context.close() }
})

test("generation observation snapshots transient Stop without waiting on a vanished visible locator", async () => {
  const { hasActiveGeneration } = await import("../../src/browser/ui.mjs")
  const { context, page } = await fixture()
  try {
    // If the observer used the former count/isEnabled sequence, hide Stop
    // immediately after counting it. The snapshot path does not perform that
    // split read and must also correctly observe the later hidden state.
    await page.locator("#busy").evaluate((node) => { node.hidden = false })
    const locate = page.locator.bind(page)
    let splitReads = 0
    page.locator = (selector) => {
      const locator = locate(selector)
      if (selector !== "#busy") return locator
      const filter = locator.filter.bind(locator)
      locator.filter = (options) => {
        const visible = filter(options)
        const count = visible.count.bind(visible)
        visible.count = async () => {
          splitReads++
          const result = await count()
          await locate("#busy").evaluate((node) => { node.hidden = true })
          return result
        }
        return visible
      }
      return locator
    }
    assert.equal(await hasActiveGeneration(page, "#busy"), true)
    assert.equal(splitReads, 0)
    await locate("#busy").evaluate((node) => { node.hidden = true })
    assert.equal(await hasActiveGeneration(page, "#busy"), false)
    await locate("body").evaluate((body) => { body.insertAdjacentHTML("beforeend", '<fieldset disabled><button class="stop">Stop</button></fieldset><div aria-disabled="true"><button class="stop">Stop</button></div>') })
    assert.equal(await hasActiveGeneration(page, ".stop"), false)
    await locate("body").evaluate((body) => { body.insertAdjacentHTML("beforeend", '<div aria-disabled="true"><button class="stop" aria-disabled="false">Stop</button></div>') })
    assert.equal(await hasActiveGeneration(page, ".stop"), true)
  } finally { await context.close() }
})

test("OpenCode 2 setup routes streamed Requests locally, reuses conversations and isolates account switches", async () => {
  const { setup } = await import("../../opencode2.mjs")
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const original = BrowserRuntime.prototype.context
  const fixtures = new Map()
  BrowserRuntime.prototype.context = async function (profile) {
    if (!fixtures.has(profile)) fixtures.set(profile, fixture())
    return (await fixtures.get(profile)).context
  }
  const methods = [], sdk = []
  let active, hooks, cleanup
  try {
    cleanup = await setup({
      integration: {
        transform: async (fn) => fn({ update: (_id, cb) => cb({}), method: { update: (entry) => methods.push(entry) } }),
        connection: { active: async () => active }
      },
      provider: { transform: async (fn) => fn({ add() {} }), reload: async () => {} },
      model: { reload: async () => {} },
      session: { hook: async () => ({ dispose: async () => {} }) },
      aisdk: { hook: async (_name, fn) => sdk.push(fn) }
    }, { Duck: async () => (hooks = await defineBrowserProvider("duckai")({}, { selectors, timeoutMs: 20000, existingBrowser: false })) })
    const connect = async () => {
      const flow = await methods[0].authorize({})
      assert.equal(flow.mode, "auto")
      assert.equal(flow.url, "")
      // Each account profile has its own fixture context; the
      // Confirm tab lives in the newest one, not always the first.
      let confirmUrl
      for (const pending of fixtures.values()) {
        const page = (await pending).context.pages()
          .find((candidate) => candidate.url().startsWith("http://127.0.0.1:"))
        if (page) confirmUrl = page.url()
      }
      assert.ok(confirmUrl)
      assert.equal((await fetch(confirmUrl, { method: "POST", headers: { origin: new URL(confirmUrl).origin } })).status, 200)
      active = await flow.callback
      return active
    }
    const a = await connect()
    // Host revalidation between rounds/turns must not drop the
    // browser-profile credential as expired (owner v0.1.9 AUTH).
    assert.ok(a.expires > Date.now() + 365 * 24 * 3600 * 1000, `credential expires ${a.expires}`)
    const models = await hooks.provider.models({}, { auth: active.metadata.v1 })
    const model = Object.keys(models)[0]
    assert.ok(model)
    let network = 0
    const options = { baseURL: "https://multiverse-browser.invalid/v1", fetch() { network++; throw new Error("must-not-fallback") } }
    await sdk[0]({ options })
    const send = (messages) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ model, messages }))
      let offset = 0
      const body = new ReadableStream({ pull(controller) {
        if (offset < bytes.length) {
          controller.enqueue(bytes.slice(offset, offset + 17))
          offset += 17
        } else controller.close()
      } })
      return options.fetch(new Request(`${options.baseURL}/chat/completions`, {
        method: "POST", headers: { "x-maxrouter-conversation-id": "opencode2-account-session" }, body, duplex: "half"
      }))
    }
    const firstMessages = [{ role: "user", content: "first account question" }]
    const firstResponse = await send(firstMessages)
    assert.equal(firstResponse.status, 200, await firstResponse.clone().text())
    const first = await firstResponse.json()
    const nextMessages = [...firstMessages, first.choices[0].message, { role: "user", content: "follow-up question" }]
    const secondResponse = await send(nextMessages)
    assert.equal(secondResponse.status, 200, await secondResponse.clone().text())
    const second = await secondResponse.json()
    assert.equal(second.conversation_id, first.conversation_id)
    const fa = await fixtures.get(a.access)
    assert.equal(fa.submissions.length, 2)
    assert.ok(!fa.submissions[1].prompt.includes("first account question"))
    const b = await connect()
    const otherResponse = await send(firstMessages)
    assert.equal(otherResponse.status, 200, await otherResponse.clone().text())
    const other = await otherResponse.json()
    assert.notEqual(other.conversation_id, first.conversation_id)
    const fb = await fixtures.get(b.access)
    assert.equal(fb.submissions.length, 1)
    assert.equal(fa.submissions.length, 2)
    active = a
    const retry = await send(nextMessages)
    assert.equal(retry.status, 200)
    assert.equal((await retry.json()).conversation_id, first.conversation_id)
    assert.equal(fa.submissions.length, 2)
    active = undefined
    assert.equal((await send(firstMessages)).status, 502)
    assert.equal(fa.submissions.length, 2)
    assert.equal(fb.submissions.length, 1)
    assert.equal(options.maxRetries, 0)
    assert.equal(network, 0)
  } finally {
    await cleanup?.()
    BrowserRuntime.prototype.context = original
    for (const pending of fixtures.values()) await (await pending).context.close()
  }
})

test("MCP agent tools use actual browser runtime, isolate agent conversations and preserve cached follow-up", async () => {
  const { BrowserHarness } = await import("../../src/browser/harness.mjs")
  const { createMcpServer } = await import("../../src/browser/mcp.mjs")
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js")
  const { context, submissions } = await fixture({}, siteById("g4f"))
  const runtime = new BrowserRuntime("g4f", { selectors: g4fSelectors, timeoutMs: 20000 })
  runtime.context = async () => context
  // Synthetic reviewed map in a temp local config: production G4F
  // stays unmapped/fail-closed; this proves MCP agent isolation
  // under a mapped fixture, not live G4F chat.
  const configRoot = await mkdtemp(join(process.cwd(), ".ui-mcp-g4f-"))
  await writeFile(join(configRoot, "browser.json"),
    JSON.stringify({ sites: { g4f: { selectors: g4fSelectors, existingBrowser: false } } }))
  const previousConfig = [process.env.MAXROUTER_CONFIG_DIR,
    process.env.MAXROUTER_CONFIG_DIR]
  process.env.MAXROUTER_CONFIG_DIR = configRoot
  const harness = new BrowserHarness({ connections: { g4f: newProfileId() }, runtimeFactory: () => runtime })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "chromium-agent-fixture", version: "1.0.0" })
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args })
    assert.notEqual(result.isError, true, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  try {
    await server.connect(a)
    await client.connect(b)
    const { models } = await call("maxrouter_models", { site: "g4f" })
    assert.equal(models.length, 2)
    assert.equal(submissions.length, 0)
    const messages = [{ role: "user", content: "planner first turn" }]
    const input = { site: "g4f", model: models[0].id, messages, agent: "planner", conversationId: "shared-host-session" }
    const first = await call("maxrouter_chat", input)
    const other = await call("maxrouter_chat", { ...input, agent: "reviewer" })
    assert.notEqual(other.conversationId, first.conversationId)
    const crossAgent = await client.callTool({ name: "maxrouter_chat", arguments: { ...input, agent: "reviewer", conversationId: first.conversationId } })
    assert.equal(crossAgent.isError, true)
    assert.equal(JSON.parse(crossAgent.content[0].text).error, "BROWSER_CONVERSATION_CONFLICT")
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "planner follow-up" })
    const second = await call("maxrouter_chat", { ...input, conversationId: first.conversationId })
    assert.equal(second.conversationId, first.conversationId)
    assert.equal(submissions.length, 3)
    assert.ok(submissions[2].prompt.includes("planner follow-up"))
    assert.ok(!submissions[2].prompt.includes("planner first turn"))
    assert.equal((await call("maxrouter_chat", { ...input, conversationId: first.conversationId })).cached, true)
    assert.equal(submissions.length, 3)
    assert.equal((await call("maxrouter_close_conversation", { site: "g4f", conversationId: first.conversationId, agent: "reviewer" })).closed, false)
    assert.equal((await call("maxrouter_close_conversation", { site: "g4f", conversationId: first.conversationId, agent: "planner" })).closed, true)
    assert.equal(context.pages().length, 2) // catalogue + the other agent's tab
  } finally {
    await client.close(); await server.close(); await harness.dispose(); await context.close()
    ;[process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR] =
      previousConfig
    if (previousConfig[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    if (previousConfig[1] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    await rm(configRoot, { recursive: true, force: true })
  }
})

test("MCP agent never adopts a reopened user tab; explicit refresh opens a managed tab", async () => {
  const { BrowserHarness } = await import("../../src/browser/harness.mjs")
  const { createMcpServer } = await import("../../src/browser/mcp.mjs")
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js")
  const { context, page, submissions } = await fixture({}, siteById("duckai"))
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  // The injected runtime is the isolated profile; the harness default
  // is now the existing-browser tab, so opt this fixture out in config
  // (same shape as the MCP G4F fixture above).
  const configRoot = await mkdtemp(join(process.cwd(), ".ui-mcp-duckai-"))
  await writeFile(join(configRoot, "browser.json"),
    JSON.stringify({ sites: { duckai: { existingBrowser: false } } }))
  const previousConfig = [process.env.MAXROUTER_CONFIG_DIR,
    process.env.MAXROUTER_CONFIG_DIR]
  process.env.MAXROUTER_CONFIG_DIR = configRoot
  const harness = new BrowserHarness({ connections: { duckai: profile }, runtimeFactory: () => runtime })
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  const server = createMcpServer(harness)
  const client = new Client({ name: "duckai-agent-fixture", version: "1.0.0" })
  const call = async (name, arguments_) => {
    const result = await client.callTool({ name, arguments: arguments_ })
    assert.notEqual(result.isError, true, result.content?.[0]?.text)
    return JSON.parse(result.content[0].text)
  }
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const { models } = await call("maxrouter_models", { site: "duckai" })
    const firstInput = {
      site: "duckai", model: models[0].id, agent: "planner", conversationId: "mcp-session-one",
      messages: [{ role: "user", content: "first local MCP fixture turn" }]
    }
    const first = await call("maxrouter_chat", firstInput)
    assert.equal(first.text, "Fixture answer")
    assert.equal(submissions.length, 1)
    const entry = [...runtime.pool(profile).entries.values()][0]
    // Conversation owns its tab; the fixture page is anchor/catalogue.
    assert.notEqual(entry.page, page)
    assert.equal(context.pages().length, 2)
    assert.equal(entry.scope.endsWith("mcp-session-one"), true)
    await entry.page.close()
    await page.close()
    assert.equal(entry.page.isClosed(), true)
    const closedContinuation = await client.callTool({ name: "maxrouter_chat", arguments: firstInput })
    assert.equal(closedContinuation.isError, true)
    assert.match(JSON.parse(closedContinuation.content[0].text).error, /^BROWSER_(SESSION_TAB_CLOSED|CONVERSATION_CLOSED)$/)
    assert.equal(submissions.length, 1, "the previous turn is never replayed on a different page")
    const reopened = await context.newPage()
    await reopened.goto(site.url)
    // H44-3: the reopened tab is unmanaged — never adopted for
    // chat/catalogue and never navigated. Chat refuses precise
    // until an explicit model refresh opens MaxRouter's own
    // managed catalogue tab in the still-open window.
    const refused = await client.callTool({ name: "maxrouter_chat", arguments: {
      ...firstInput, conversationId: "mcp-session-two",
      messages: [{ role: "user", content: "independent local MCP fixture turn" }]
    } })
    assert.equal(refused.isError, true)
    assert.match(JSON.parse(refused.content[0].text).error, /^BROWSER_SESSION_TAB_CLOSED/)
    assert.equal(submissions.length, 1)
    runtime.contexts.set(profile, context)
    await runtime.models(profile, undefined, { forceRefresh: true })
    assert.notEqual(runtime.cataloguePages.get(profile), reopened)
    const second = await call("maxrouter_chat", {
      ...firstInput, conversationId: "mcp-session-two",
      messages: [{ role: "user", content: "independent local MCP fixture turn" }]
    })
    assert.equal(second.text, "Fixture answer")
    assert.equal(submissions.length, 2)
    assert.equal(submissions[1].prompt.includes("independent local MCP fixture turn"), true)
  } finally {
    await client.close(); await server.close(); await harness.dispose(); await context.close()
    ;[process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR] =
      previousConfig
    if (previousConfig[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    if (previousConfig[1] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    await rm(configRoot, { recursive: true, force: true })
  }
})

test("uncertain agent turn cannot be resent by changing host ID or UI model and creates no replacement tab", async () => {
  const { context, submissions } = await fixture({ neverDone: true })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 12000, turnTimeoutMs: 180000 })
  runtime.context = async () => context
  const profile = newProfileId()
  const agent = "a".repeat(64)
  try {
    const models = [...(await runtime.models(profile)).keys()]
    const messages = [{ role: "user", content: "one uncertain fixture turn" }]
    await assert.rejects(runtime.chatTurn(profile, { model: models[0], messages }, undefined, { key: "original-host-id", agent }), /BROWSER_RESPONSE_TIMEOUT: answer element landed but generation still busy/)
    assert.equal(submissions.length, 1)
    assert.equal(context.pages().length, 2) // anchor/catalogue plus quarantined uncertain conversation tab
    for (const model of models) {
      await assert.rejects(runtime.chatTurn(profile, { model, messages }, undefined, { key: "replacement-host-id", agent }), /BROWSER_TURN_UNCERTAIN/)
    }
    assert.equal(submissions.length, 1)
    assert.equal(context.pages().length, 2)
    // Quarantined uncertain entry is retained as evidence, not retired.
    assert.equal(runtime.pool(profile).entries.size, 1)
  } finally { await runtime.dispose(); await context.close() }
})

test("cancelled queued close preserves the real fixture tab and its next exact continuation", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  let release
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const messages = [{ role: "user", content: "first question" }]
    const first = await runtime.chatTurn(profile, { model, messages, conversation_id: "cancel-close-session" })
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    const gate = new Promise((resolve) => { release = resolve })
    const blocked = runtime.serial(profile, () => gate)
    const abort = new AbortController()
    const closing = runtime.closeConversation(profile, first.conversationId, "", abort.signal)
    abort.abort()
    release()
    await blocked
    await assert.rejects(closing, { name: "AbortError" })
    await runtime.serial(profile, async () => {})
    assert.equal(entry.page.isClosed(), false)
    assert.equal(context.pages().length, 2) // anchor/catalogue plus conversation tab
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "follow-up after cancelled close" })
    const next = await runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId })
    assert.equal(next.conversationId, first.conversationId)
    assert.equal(runtime.pool(profile).entries.get(next.conversationId).page, entry.page)
    assert.equal(submissions.length, 2)
  } finally { release?.(); await runtime.dispose(); await context.close() }
})


test("saved picker-type replacements reach actual runtime discovery, two turns and cache", async () => {
  const previous = process.env.MAXROUTER_CONFIG_DIR
  const root = await mkdtemp(join(tmpdir(), "multiverse-runtime-config-"))
  process.env.MAXROUTER_CONFIG_DIR = root
  const custom = { modelTrigger: "#config-picker", modelOptions: '[role="menuitemradio"]', modelIdAttribute: "data-model-id" }
  const { modelSelect, ...chatSelectors } = selectors
  try {
    for (const direction of ["native-to-custom", "custom-to-native"]) {
      const saved = direction === "native-to-custom" ? selectors : { ...chatSelectors, ...custom }
      const override = direction === "native-to-custom" ? custom : { modelSelect }
      await writeFile(join(root, "browser.json"), JSON.stringify({ sites: { gemma: { selectors: saved, timeoutMs: 20000 } } }))
      const context = await browser.newContext()
      let runtime
      const submissions = []
      try {
        await context.exposeBinding("recordSubmit", (_source, value) => submissions.push(value))
        await context.route("**/*", (route) => route.request().url() === siteById("gemma").url
          ? route.fulfill({ contentType: "text/html", body: html() + `
            <button id="config-picker">Models</button><section id="config-options" hidden>
            <button role="menuitemradio" data-model-id="a" aria-checked="true">Model A</button>
            <button role="menuitemradio" data-model-id="b" aria-checked="false">Model B</button></section>
            <script>
            const menu=document.getElementById('config-options');
            document.getElementById('config-picker').onclick=()=>{menu.hidden=false};
            document.addEventListener('keydown',event=>{if(event.key==='Escape') menu.hidden=true});
            menu.querySelectorAll('button').forEach(button=>button.onclick=()=>{
              menu.querySelectorAll('button').forEach(option=>option.setAttribute('aria-checked',String(option===button)));
              document.getElementById('models').value=button.dataset.modelId; menu.hidden=true;
            });
            </script>` }) : route.abort())
        const page = await context.newPage()
        await page.goto(siteById("gemma").url)
        runtime = new BrowserRuntime("gemma", optionsForSite("gemma", { selectors: override }))
        runtime.context = async () => context
        const profile = newProfileId()
        const models = [...(await runtime.models(profile)).values()]
        assert.deepEqual(models.map(({ name }) => name), ["Model A", "Model B"])
        const messages = [{ role: "user", content: "configured first turn" }]
        const first = await runtime.chatTurn(profile, { model: models[1].id, messages }, undefined, { key: direction })
        const entry = runtime.pool(profile).entries.get(first.conversationId)
        messages.push({ role: "assistant", content: first.text }, { role: "user", content: "configured next turn" })
        const next = await runtime.chatTurn(profile, { model: models[1].id, messages, conversation_id: first.conversationId })
        const cached = await runtime.chatTurn(profile, { model: models[1].id, messages, conversation_id: next.conversationId })
        assert.equal(next.conversationId, first.conversationId)
        assert.equal(runtime.pool(profile).entries.get(next.conversationId).page, entry.page)
        assert.equal(cached.cached, true)
        assert.equal(submissions.length, 2)
        assert.deepEqual(submissions.map(({ model }) => model), ["b", "b"])
        assert.ok(!submissions[1].prompt.includes("configured first turn"))
      } finally { await runtime?.dispose(); await context.close() }
    }
  } finally {
    if (previous === undefined) delete process.env.MAXROUTER_CONFIG_DIR
    else process.env.MAXROUTER_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  }
})


test("native picker refuses a website that reverts the requested selection", async () => {
  const { context, page, submissions } = await fixture({ resetModelOnSelect: true })
  try {
    const model = [...(await discoverModels(page, site, selectors)).values()][1]
    await assert.rejects(selectModel(page, selectors, model), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("runtime refuses native model drift caused by filling the first turn before Send", async () => {
  const { context, submissions } = await fixture({ resetModelOnInput: true })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][1]
    await assert.rejects(runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "model-drift first turn" }] }, undefined, { key: "first-model-drift" }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 0)
    // Durable keyed pre-dispatch refusal keeps the resumable entry/tab.
    assert.equal(runtime.pool(profile).entries.size, 1)
    assert.equal(runtime.pool(profile).uncertain.size, 0)
  } finally { await runtime.dispose(); await context.close() }
})

// Trigger-label fast path guard: a fill-induced reset to the default
// model changes the trigger label, so sendChat must fall through to
// the full checked-state proof and refuse, never dispatch on the
// wrong model.
test("custom picker refuses fill-induced reset to default model", async () => {
  const { context, submissions } = await fixture({ customPicker: true, conversationLayout: true, resetModelOnInput: true, generationMs: 200 })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 10_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const modelB = [...listed.values()].find((model) => model.name === "Model B").id
    await assert.rejects(runtime.chatTurn(profile,
      { model: modelB, messages: [{ role: "user", content: "hi" }] }, AbortSignal.timeout(45_000)),
      /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 0, "nothing dispatched on the wrong model")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
test("runtime refuses post-input native model drift on a continuation without a second Send", async () => {  const { context, submissions } = await fixture({ resetModelOnFollowup: true })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][1]
    const messages = [{ role: "user", content: "model-drift initial question" }]
    const first = await runtime.chatTurn(profile, { model, messages }, undefined, { key: "followup-model-drift" })
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "model-drift next question" })
    await assert.rejects(runtime.chatTurn(profile, { model, messages, conversation_id: first.conversationId }), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 1)
    // Pre-submit drift refusal keeps the conversation entry/tab (the
    // user can restore the model in the open tab); nothing uncertain.
    assert.equal(runtime.pool(profile).entries.size, 1)
    assert.equal(runtime.pool(profile).uncertain.size, 0)
  } finally { await runtime.dispose(); await context.close() }
})

test("repeated Connect opens one fixture setup and the real helper confirms guest models without Send", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors })
  let opened = 0
  runtime.context = async () => { opened++; return context }
  try {
    const [first, repeated] = await Promise.all([runtime.authorize(), runtime.authorize()])
    assert.equal(first, repeated)
    assert.equal(first.url, "")
    assert.equal(opened, 1)
    assert.equal(context.pages().length, 2)
    const page = context.pages().find((candidate) => candidate.url().startsWith("http://127.0.0.1:"))
    assert.ok(page)
    assert.match(await page.title(), /MaxRouter Confirm/)
    assert.equal(await page.getByRole("heading", { name: "One window, two tabs" }).count(), 1)
    assert.ok((await page.locator("body").innerText()).includes("Do not sign in to Chrome"))
    assert.ok((await page.locator("body").innerText()).includes("Guest access"))
    const confirm = page.getByRole("button", { name: "Confirm session and discover models", exact: true })
    assert.equal(await confirm.isEnabled(), true)
    await confirm.click()
    assert.equal((await first.callback()).type, "success")
    assert.equal(await repeated.callback(), await first.callback())
    assert.equal(runtime.authorization, null)
    assert.equal(submissions.length, 0)
    assert.equal(opened, 1)
  } finally { await runtime.dispose(); await context.close() }
})

test("unmapped helper (AskAI) offers Observe instead of impossible confirmation and Cancel closes only its setup", async () => {
  const { context, submissions } = await fixture({}, siteById("askai"))
  const runtime = new BrowserRuntime("askai")
  runtime.context = async () => context
  try {
    const flow = await runtime.authorize()
    assert.equal(flow.url, "")
    const page = context.pages().find((candidate) => candidate.url().startsWith("http://127.0.0.1:"))
    assert.ok(page)
    assert.equal(await page.getByRole("heading", { name: "MaxRouter Confirm — AskAI.free: browser setup only", exact: true }).count(), 1)
    // No impossible confirmation: the only submit action is the
    // read-only Observe report, which cannot connect chat.
    assert.equal(await page.getByRole("button", { name: "Confirm session and discover models", exact: true }).count(), 0)
    assert.equal(await page.getByRole("button", { name: "Observe page and report (chat map missing)", exact: true }).isEnabled(), true)
    await page.getByRole("button", { name: "Cancel connection", exact: true }).click()
    await assert.rejects(flow.callback(), /BROWSER_SIGN_IN_CANCELLED/)
    assert.equal(context.pages().length, 0)
    assert.equal(runtime.authorization, null)
    assert.equal(submissions.length, 0)
  } finally { await runtime.dispose(); await context.close() }
})

test("failed confirmation offers real Back and Cancel controls without opening another setup or auto-retrying", async () => {
  const { confirmationPage } = await import("../../src/browser/confirmation.mjs")
  let ready = false, checks = 0
  const helper = await confirmationPage({ label: "Fixture site", validate: async () => {
    checks++
    if (!ready) throw new Error("private-fixture-selector-and-token")
    return 1 // discovered model count; confirm requires a positive count
  } })
  const context = await browser.newContext()
  try {
    const origin = new URL(helper.url).origin
    await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const page = await context.newPage()
    await page.goto(helper.url)
    await page.getByRole("button", { name: "Confirm session and discover models", exact: true }).click()
    assert.equal(await page.getByRole("heading", { name: "Connection not ready", exact: true }).count(), 1)
    assert.equal(await page.getByRole("button", { name: "Cancel connection", exact: true }).count(), 1)
    assert.ok(!(await page.locator("body").innerText()).includes("private-fixture-selector-and-token"))
    assert.equal(checks, 1)
    await page.getByRole("link", { name: "Back to connection", exact: true }).click()
    assert.equal(page.url(), helper.url)
    assert.equal(checks, 1)
    assert.equal(context.pages().length, 1)
    ready = true
    await page.getByRole("button", { name: "Confirm session and discover models", exact: true }).click()
    await helper.completion
    assert.equal(checks, 2)
  } finally { helper.cancel(); await context.close() }
})

test("closing the actual pending one-window context settles authorization", async () => {
  const { context, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai")
  let opened = 0, timer
  runtime.context = async () => { opened++; return context }
  try {
    const flow = await runtime.authorize()
    assert.equal(flow.url, "")
    assert.equal(context.pages().length, 2)
    const outcome = flow.callback().then(() => "unexpected-success", (error) => error.message)
    await context.close()
    assert.equal(await Promise.race([outcome, new Promise((resolve) => { timer = setTimeout(() => resolve("still-pending"), 2000) })]), "BROWSER_SIGN_IN_CANCELLED")
    assert.equal(runtime.authorization, null)
    assert.equal(runtime.helpers.size, 0)
    assert.equal(submissions.length, 0)
    assert.equal(opened, 1) // closure must never open a replacement browser
  } finally { clearTimeout(timer); await runtime.dispose(); await context.close() }
})

// Site-shaped, sanitized intercepted fixtures. Never evidence of live access.
async function gemmaProductionFixture({ markerReplies = false } = {}) {
  const target = siteById("gemma")
  const context = await browser.newContext()
  const submissions = []
  await context.exposeBinding("recordGemmaTurn", (_source, entry) => submissions.push(entry))
  const options = Array.from({ length: 10 }, (_, index) => `<button role="menuitem">Fixture model ${index + 1}</button>`).join("")
  await context.route("**/*", (route) => route.request().url() === target.url ? route.fulfill({ contentType: "text/html", body: `<!doctype html>
    <button aria-label="Start a new chat from the sidebar">New Chat</button><textarea></textarea>
    <button aria-label="Send message" disabled>Send</button><button aria-label="Stop generating" hidden>Stop</button>
    <button aria-haspopup="menu" aria-expanded="false">Fixture model 1</button><section id="choices" hidden>${options}
      <div class="model-row"><button role="menuitem">GPT-5.4</button><span class="upgrade-badge">UPGRADE</span></div><button role="menuitem" aria-disabled="true">Unavailable</button></section><main></main>
    <script>
      const input=document.querySelector('textarea'), send=document.querySelector('[aria-label="Send message"]');
      const stop=document.querySelector('[aria-label="Stop generating"]'), trigger=document.querySelector('[aria-haspopup="menu"]'), menu=document.getElementById('choices');
      const dismiss=()=>{menu.hidden=true;trigger.setAttribute('aria-expanded','false')};
      trigger.onclick=()=>{menu.hidden=!menu.hidden;trigger.setAttribute('aria-expanded',String(!menu.hidden))};
      document.addEventListener('keydown',e=>{if(e.key==='Escape') dismiss()});
      menu.querySelectorAll('button').forEach(option=>option.onclick=()=>{trigger.textContent=option.textContent;dismiss()});
      input.oninput=()=>{send.disabled=true;setTimeout(()=>send.disabled=!input.value.trim(),150)};
      document.querySelector('[aria-label="Start a new chat from the sidebar"]').onclick=()=>{document.querySelector('main').replaceChildren();input.value='';send.disabled=true};
      send.onclick=()=>{
        const finals=document.querySelectorAll('.chat-markdown.bg-transparent.text-foreground');
        const answer=${markerReplies}?'ORCHID':finals.length===0?'Fixture answer 1':finals.length===1&&finals[0].textContent==='Fixture answer 1'?'Fixture answer 2':'Invalid fixture history';
        window.recordGemmaTurn({prompt:input.value,model:trigger.textContent});stop.hidden=false;
        const echo=document.createElement('div');echo.className='user-echo';echo.textContent=input.value;document.querySelector('main').append(echo);input.value='';
        const reasoning=document.createElement('div');reasoning.className='chat-markdown reasoning';reasoning.textContent='Reasoning must not be returned';document.querySelector('main').append(reasoning);
        const final=document.createElement('div');final.className='chat-markdown bg-transparent text-foreground';final.textContent='Partial';document.querySelector('main').append(final);
        setTimeout(()=>{final.textContent=answer;stop.hidden=true},350);
      };
    </script>` }) : route.abort())
  const page = await context.newPage()
  await page.goto(target.url)
  return { context, page, submissions }
}

test("Gemma production map keeps ten enabled choices, delayed Send, final-only two turns and no third dispatch", async () => {
  const { context, page, submissions } = await gemmaProductionFixture()
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 20000 }) // no selector overrides
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const map = siteById("gemma").selectors
    assert.equal(await page.locator(map.send).isEnabled(), false)
    const models = [...(await runtime.models(profile)).values()]
    assert.equal(models.length, 10)
    assert.ok(models.every(({ name }) => !/Upgrade|Unavailable/.test(name)))
    assert.equal(submissions.length, 0)
    const messages = [{ role: "user", content: "Gemma fixture first question" }]
    const first = await runtime.chatTurn(profile, { model: models[1].id, messages }, undefined, { key: "gemma-production-fixture" })
    assert.equal(first.text, "Fixture answer 1")
    const entry = runtime.pool(profile).entries.get(first.conversationId)
    assert.equal(await entry.page.locator(".chat-markdown").count(), 2)
    assert.equal(await entry.page.locator(map.assistant).count(), 1)
    messages.push({ role: "assistant", content: first.text }, { role: "user", content: "Gemma fixture follow-up" })
    const request = { model: models[1].id, messages, conversation_id: first.conversationId }
    const next = await runtime.chatTurn(profile, request)
    assert.equal(next.text, "Fixture answer 2")
    assert.equal(next.conversationId, first.conversationId)
    assert.equal(runtime.pool(profile).entries.get(next.conversationId).page, entry.page)
    const cached = await runtime.chatTurn(profile, request)
    assert.equal(cached.cached, true)
    assert.equal(cached.text, next.text)
    assert.equal(submissions.length, 2)
    assert.deepEqual(submissions.map(({ model }) => model), ["Fixture model 2", "Fixture model 2"])
    assert.ok(!submissions[1].prompt.includes("Gemma fixture first question"))
    assert.ok(!next.text.includes("Reasoning"))
    assert.equal(context.pages().length, 2) // anchor/catalogue plus conversation tab
    const { assertAnswerHistory } = await import("../../src/browser/ui.mjs")
    await assertAnswerHistory(entry.page, map, entry.answerHashes)
    await assert.rejects(assertAnswerHistory(entry.page, { ...map, assistant: ".chat-markdown" }, entry.answerHashes), /BROWSER_CONVERSATION_CONFLICT/)
    assert.equal(submissions.length, 2)
  } finally { await runtime.dispose(); await context.close() }
})

test("Duck.ai complete production map reads enabled checked models and no longer blocks connection on the map gate", async () => {
  const { context, page, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai")
  runtime.context = async () => context
  try {
    await page.locator("body").evaluate((body) => {
      body.innerHTML = `<textarea name="user-prompt"></textarea><textarea name="user-prompt" hidden></textarea>
        <button type="submit" aria-label="Ask" disabled>Ask</button><button>New Chat</button>
        <button aria-label="Stop generating" hidden disabled>Stop</button><button data-testid="model-picker-button">Models</button>
        <section id="partial-choices" hidden><button role="menuitemradio" data-testid="a" aria-checked="true">Fixture A</button>
        <button role="menuitemradio" data-testid="b" aria-checked="false">Fixture B</button>
        <button role="menuitemradio" data-testid="locked" aria-disabled="true">Locked</button>
        <button role="menuitemradio" data-testid="hidden" hidden>Hidden</button></section>`
      window.choiceClicks=0
      document.querySelector('[data-testid="model-picker-button"]').onclick=()=>document.getElementById('partial-choices').hidden=false
      document.addEventListener('keydown',e=>{if(e.key==='Escape') document.getElementById('partial-choices').hidden=true})
      document.querySelectorAll('[role="menuitemradio"]').forEach(option=>option.onclick=()=>window.choiceClicks++)
    })
    const map = siteById("duckai").selectors
    const first = await discoverUIModels(page, site, map)
    const repeated = await discoverUIModels(page, site, map)
    assert.deepEqual([...first], [...repeated])
    assert.equal(first.size, 2)
    await selectModel(page, map, [...first.values()][0], { preserveCurrent: true })
    assert.equal(await page.evaluate(() => window.choiceClicks), 0)
    const profile = newProfileId()
    // The live assistant map is complete, so the map gate no longer refuses
    // model discovery. The fixture page cannot complete a turn (no assistant
    // element, disabled Ask), so chat still fails closed without dispatch.
    const models = await runtime.models(profile)
    assert.equal(models.size, 2)
    await assert.rejects(
      runtime.chatTurn(profile, { model: [...first.keys()][0], messages: [{ role: "user", content: "must not send" }] }),
      (error) => error instanceof Error && !/BROWSER_MAPPING_REQUIRED/.test(error.message)
    )
    assert.equal(submissions.length, 0)
    // A failed probe turn keeps the connected page open; its probe
    // tab stays warm in the window for the next round (bounded).
    assert.ok(context.pages().includes(page))
    assert.ok(context.pages().length <= 2)
  } finally { await runtime.dispose(); await context.close() }
})

test("AskAI has no live map: landing hero form is not a chat composer and nothing is sent", async () => {
  const target = siteById("askai"), context = await browser.newContext()
  const runtime = new BrowserRuntime("askai")
  runtime.context = async () => context
  try {
    // Live landing DOM re-checked 2026-12-10 (guest only, 0 sends): the
    // stale #messageInput/#sendButton/#newChatButton are absent; the only
    // textarea is the hero form, and Google is a hidden modal link.
    await context.route("**/*", (route) => route.request().url() === target.url ? route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <body class="landing"><form id="heroForm" action="/chatgpt-4o" method="GET"><textarea id="heroTextarea" class="lp-textarea" name="initialQuery" placeholder="Ask AI anything…"></textarea><button id="clearBtn" class="lp-clear-btn" type="button"></button></form>
      <div id="upgradeModal" class="modal-overlay" style="display:none"><a class="btn btn-google" href="/auth/google">Sign In with Google</a></div>
      <button id="trial">Start free trial</button><button>Login</button><script>window.actions=0;document.querySelectorAll('button, a').forEach(el=>el.addEventListener('click',()=>window.actions++))</script>` }) : route.abort())
    const page = await context.newPage()
    await page.goto(target.url)
    assert.equal(await page.locator("#messageInput").count(), 0)
    assert.equal(await page.locator("#sendButton").count(), 0)
    assert.equal(await page.locator("#newChatButton").count(), 0)
    assert.equal(target.selectors.composer, undefined)
    const profile = newProfileId()
    await assert.rejects(runtime.models(profile), /BROWSER_MAPPING_REQUIRED/)
    await assert.rejects(runtime.chatTurn(profile, { model: "current", messages: [{ role: "user", content: "must not send" }] }), /BROWSER_MAPPING_REQUIRED/)
    // Even filling the hero textarea must not bypass the missing map.
    await page.locator("#heroTextarea").fill("must not send")
    await assert.rejects(runtime.models(profile), /BROWSER_MAPPING_REQUIRED/)
    assert.equal(await page.evaluate(() => window.actions), 0)
    assert.equal(context.pages().length, 1)
  } finally { await runtime.dispose(); await context.close() }
})


test("independent Gemma second-model review uses enabled alternate selection, exact context and two attempts only", async () => {
  const { runGemmaSecondModel } = await import("../../scripts/review-gemma-second-model.mjs")
  const { context, submissions } = await gemmaProductionFixture({ markerReplies: true })
  const report = { liveChatVerified: false, dispatchAttempts: 0, turnUncertain: false }
  const checkpoints = []
  try {
    await runGemmaSecondModel(context, report, (value) => checkpoints.push({ ...value }))
    assert.equal(report.enabledUiModelCount, 10)
    assert.equal(report.differentFromInitialSelection, true)
    assert.notEqual(report.initialUiModelId, report.secondUiModelId)
    assert.equal(report.firstExactExpected, true)
    assert.equal(report.followUpExactExpected, true)
    assert.equal(report.sameConversationId, true)
    assert.equal(report.sameTab, true)
    assert.equal(report.cachedWithoutThirdAttempt, true)
    assert.equal(report.secondModelGuestFlowPassed, true)
    assert.equal(report.liveChatVerified, false)
    assert.equal(report.dispatchAttempts, 2)
    assert.equal(report.turnUncertain, false)
    assert.equal(submissions.length, 2)
    assert.deepEqual(submissions.map(({ model }) => model), ["Fixture model 2", "Fixture model 2"])
    assert.ok(checkpoints.some((row) => row.dispatchAttempts === 1 && row.turnUncertain === true))
    assert.ok(checkpoints.some((row) => row.dispatchAttempts === 2 && row.turnUncertain === true))
  } finally { await context.close() }
})

test("Gemma second-model review stops at an access gate without model switching or dispatch", async () => {
  const { runGemmaSecondModel } = await import("../../scripts/review-gemma-second-model.mjs")
  const context = await browser.newContext()
  const report = { liveChatVerified: false, dispatchAttempts: 0, turnUncertain: false }
  try {
    await context.route("**/*", (route) => route.request().url() === siteById("gemma").url ? route.fulfill({ status: 403, contentType: "text/html", body: "<h1>Security verification</h1>" }) : route.abort())
    await assert.rejects(runGemmaSecondModel(context, report), /BROWSER_PUBLIC_ACCESS_STOP/)
    assert.equal(report.dispatchAttempts, 0)
    assert.equal(report.turnUncertain, false)
    assert.equal(report.liveChatVerified, false)
    assert.equal(context.pages().length, 1)
  } finally { await context.close() }
})

for (const pickerKind of ["text", "radio"]) {
  for (const priorTurns of [0, 1]) {
    test(`custom ${pickerKind} model drift on composer input refuses ${priorTurns ? "follow-up" : "first turn"} before dispatch`, async () => {
      const { context, page, submissions } = await fixture()
      const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#drift-picker",
        modelOptions: pickerKind === "text" ? '[role="menuitem"]' : '[role="menuitemradio"]',
        modelIdAttribute: pickerKind === "text" ? "text" : "data-model-id" }
      try {
        await page.evaluate(({ pickerKind, priorTurns }) => {
          const role = pickerKind === "text" ? "menuitem" : "menuitemradio"
          document.body.insertAdjacentHTML("beforeend", `<button id="drift-picker">Model A</button><section id="drift-options" hidden>
            <button role="${role}" data-model-id="a" aria-checked="true">Model A</button>
            <button role="${role}" data-model-id="b" aria-checked="false">Model B</button></section>`)
          window.driftModelClicks = 0
          document.getElementById("drift-picker").onclick = () => { document.getElementById("drift-options").hidden = false }
          document.querySelectorAll(`#drift-options [role]`).forEach((node) => node.onclick = () => { window.driftModelClicks++ })
          document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("drift-options").hidden = true })
          if (priorTurns) document.getElementById("answers").innerHTML = '<div class="answer">Earlier final answer</div>'
          document.getElementById("prompt").addEventListener("input", () => {
            document.getElementById("drift-picker").textContent = "Model B"
            document.querySelectorAll('#drift-options [role]').forEach((node) => node.setAttribute("aria-checked", String(node.dataset.modelId === "b")))
          })
        }, { pickerKind, priorTurns })
        const model = [...(await discoverModels(page, site, custom)).values()][0]
        await selectModel(page, custom, model, { preserveCurrent: true })
        let attempted = 0
        await assert.rejects(sendChat(page, site, custom, { prompt: "must not send", timeoutMs: 20000,
          expectedAnswers: priorTurns, expectedModel: model, onSubmit: () => { attempted++ } }), /BROWSER_CONVERSATION_CONFLICT/)
        assert.equal(attempted, 0)
        assert.equal(submissions.length, 0)
        assert.equal(await page.evaluate(() => window.driftModelClicks), 0)
        assert.equal(await page.locator("#drift-picker").innerText(), "Model B")
      } finally { await context.close() }
    })
  }
}

test("attribute-identity picker without observable checked state refuses selection before clicking", async () => {
  const { context, page, submissions } = await fixture()
  const custom = { ...selectors, modelSelect: undefined, modelTrigger: "#unproved-picker",
    modelOptions: '[role="option"]', modelIdAttribute: "data-model-id" }
  try {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", '<button id="unproved-picker">Models</button><section id="unproved-options" hidden><button role="option" data-model-id="a">Model A</button><button role="option" data-model-id="b">Model B</button></section>')
      window.unprovedClicks = 0
      document.getElementById("unproved-picker").onclick = () => { document.getElementById("unproved-options").hidden = false }
      document.querySelectorAll('#unproved-options [role]').forEach((node) => node.onclick = () => { window.unprovedClicks++; document.getElementById("unproved-options").hidden = true })
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.getElementById("unproved-options").hidden = true })
    })
    const model = [...(await discoverModels(page, site, custom)).values()][1]
    await assert.rejects(selectModel(page, custom, model), /BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(await page.evaluate(() => window.unprovedClicks), 0)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

for (const id of ["t3-chat"]) {
  test(`${id} screenshot cookie flow refuses import before any profile, launch or mutation`, async () => {
    // Two-path gap G2/G4: a cookie-file path must never create a profile
    // and launch a browser for a connection that cannot confirm. The
    // refusal happens in authorize() itself now — no helper page, no
    // navigation, no cookie mutation — instead of a setup-only helper.
    const context = await browser.newContext()
    const sitePage = await context.newPage()
    let visits = 0, imports = 0
    await context.route("**/*", (route) => { visits++; return route.abort() })
    context.addCookies = async () => { imports++; throw new Error("must-not-import") }
    const runtime = new BrowserRuntime(id)
    const cataloguesBefore = runtime.catalogues.size
    runtime.context = async () => context
    try {
      await assert.rejects(runtime.authorize("cookies"), /BROWSER_MAPPING_REQUIRED/)
      await assert.rejects(runtime.authorize("cookies"), /no browser was opened and no profile was created/)
      assert.equal(imports, 0)
      assert.equal(visits, 0)
      assert.equal(sitePage.url(), "about:blank")
      assert.equal(runtime.catalogues.size, cataloguesBefore)
      assert.equal(runtime.helpers.size, 0)
      assert.equal(runtime.authorization, undefined)
    } finally { await runtime.dispose(); await context.close() }
  })
}

for (const lateRender of ["text", "duplicate", "busy", "error", "done"]) {
  test(`final ${lateRender} render during history validation is not returned or cached as a stale success`, async () => {
    const { context, submissions } = await fixture()
    // The done variant proves the retained-composer path: with the
    // done marker removed during validation and no busy mapped, a
    // retained draft must time out, never serve. The basic fixture
    // clears the composer like a real site, so restore the draft
    // after each dispatch in this variant only.
    if (lateRender === "done") await context.addInitScript(() => {
      window.addEventListener("DOMContentLoaded", () => {
        document.addEventListener('click', (event) => {
          if (event.target.id !== 'send') return
          const draft = document.getElementById('prompt').value
          setTimeout(() => { document.getElementById('prompt').value = draft }, 0)
        }, true)
        document.getElementById('send').addEventListener('click', () => {
          const answer = document.querySelector('.answer:last-child')
          setTimeout(() => answer.insertAdjacentHTML('beforeend', '<span class="fixture-done" style="display:inline-block;width:10px;height:10px"></span>'), 450)
        })
      })
    })
    // The connected tab was already loaded: initialization scripts no
    // longer rely on the runtime creating another document for every chat.
    if (lateRender === "done") await context.pages()[0].evaluate(() => {
      document.addEventListener('click', (event) => {
        if (event.target.id !== 'send') return
        const draft = document.getElementById('prompt').value
        setTimeout(() => { document.getElementById('prompt').value = draft }, 0)
      }, true)
      document.getElementById('send').addEventListener('click', () => {
        const answer = document.querySelector('.answer:last-child')
        setTimeout(() => answer.insertAdjacentHTML('beforeend', '<span class="fixture-done" style="display:inline-block;width:10px;height:10px"></span>'), 450)
      })
    })
    const runtime = new BrowserRuntime("duckai", { selectors: lateRender === "done" ? { ...selectors, busy: "#unmapped-stop", done: ".fixture-done" } : selectors, timeoutMs: 20000 })
    runtime.context = async () => context
    const profile = newProfileId()
    try {
      const model = [...(await runtime.models(profile)).keys()][0]
      const messages = [{ role: "user", content: "first" }]
      const first = await runtime.chatTurn(profile, { model, messages })
      const page = runtime.pool(profile).entries.get(first.conversationId).page
      const locate = page.locator.bind(page)
      let injected = false
      const injectLateRender = async (answers) => {
        // Inject only once the second answer exists, so the late
        // render lands during final history validation, never
        // pre-dispatch.
        if (injected || await answers.count() <= 1) return
        injected = true
        await page.evaluate((kind) => {
          const current = document.querySelectorAll('.answer')[1]
          if (kind === "duplicate") current.after(current.cloneNode(true))
          else if (kind === "error") document.getElementById('error').hidden = false
          else if (kind === "done") current.querySelector('.fixture-done').remove()
          else if (kind === "text") current.textContent = "Late complete final answer"
          else {
            document.getElementById('busy').hidden = false
            current.textContent = "Late partial render"
            setTimeout(() => { current.textContent = "Late complete final answer"; document.getElementById('busy').hidden = true }, 250)
          }
        }, lateRender)
      }
      page.locator = (selector, ...args) => {
        const raw = locate(selector, ...args)
        if (selector !== selectors.assistant) return raw
        return { filter: (options) => {
          const answers = raw.filter(options)
          return { count: () => answers.count(), evaluateAll: async (...args) => {
            const value = await answers.evaluateAll(...args)
            // assertAnswerHistory hashes in-page via evaluateAll
            // with arg {offset,count,cap}; readAnswerTextAt passes
            // {index,cap} and the final snapshot a bare cap number,
            // so keying on that shape lands the injection during
            // final history validation, after the real hashes are
            // read. A non-array result means crypto.subtle was
            // unavailable in-page: leave injection to the innerText
            // fallback hook below, as before.
            const arg = args[1]
            if (Array.isArray(value) && arg && typeof arg === "object"
              && "offset" in arg && "count" in arg && "cap" in arg)
              await injectLateRender(answers)
            return value
          }, nth: (index) => {
            const answer = answers.nth(index)
            if (index !== 0) return answer
            return { innerText: async (...args) => {
              const value = await answer.innerText(...args)
              await injectLateRender(answers)
              return value
            } }
          } }
        } }
      }
      messages.push({ role: "assistant", content: first.text }, { role: "user", content: "second" })
      const request = { model, messages, conversation_id: first.conversationId }
      if (["duplicate", "error", "done"].includes(lateRender)) {
        const expectedError = lateRender === "error" ? /BROWSER_SITE_ERROR/ : lateRender === "done" ? /BROWSER_RESPONSE_TIMEOUT/ : /BROWSER_AMBIGUOUS_RESPONSE|BROWSER_CONVERSATION_CONFLICT/
        await assert.rejects(runtime.chatTurn(profile, request), expectedError)
        // Submitted-uncertain entry + tab are retained as
        // reconciliation evidence (F10 quarantine), not retired.
        assert.equal(runtime.pool(profile).entries.size, 1)
        assert.equal(runtime.pool(profile).uncertain.size, 1)
        await assert.rejects(runtime.chatTurn(profile, { ...request, conversation_id: "replacement-key" }), /BROWSER_TURN_UNCERTAIN/)
      } else {
        const next = await runtime.chatTurn(profile, request)
        assert.equal(next.text, "Late complete final answer")
        assert.equal(next.conversationId, first.conversationId)
        assert.equal(runtime.pool(profile).entries.get(next.conversationId).page, page)
        const cached = await runtime.chatTurn(profile, request)
        assert.equal(cached.cached, true)
        assert.equal(cached.text, next.text)
      }
      assert.equal(injected, true)
      assert.equal(submissions.length, 2)
    } finally { await runtime.dispose(); await context.close() }
  })
}

for (const [status, code] of [[403, "BROWSER_ACCESS_DENIED"], [429, "BROWSER_RATE_LIMITED"]]) {
  for (const stage of ["authorize", "models", "chat"]) {
    test(`g4f browser ${stage} stops on document ${status} even if the error page has chat-shaped DOM`, async () => {
      const context = await browser.newContext()
      let visits = 0, dispatches = 0
      await context.exposeBinding("recordSubmit", () => { dispatches++ })
      await context.route("**/*", (route) => {
        // The one-window Confirm tab is loopback; only the site
        // document is refused, everything else external aborts.
        if (route.request().url().startsWith("http://127.0.0.1:")) return route.continue()
        if (route.request().url() !== siteById("g4f").url) return route.abort()
        visits++
        return route.fulfill({ status: stage === "chat" && visits === 1 ? 200 : status, contentType: "text/html", body: html() })
      })
      const runtime = new BrowserRuntime("g4f", { selectors: g4fSelectors, timeoutMs: 20000 })
      runtime.context = async () => context
      const profile = newProfileId()
      try {
        if (stage === "authorize") {
          // Connect-fix: 403/429 keep the setup window and profile so
          // the owner can solve the challenge/sign in; the flow stays
          // open with the precise code and nothing is dispatched.
          const flow = await runtime.authorize()
          assert.ok(flow.instructions.includes(code))
          for (const helper of runtime.helpers) helper.cancel()
          await assert.rejects(flow.callback(), /BROWSER_SIGN_IN_CANCELLED/)
        } else {
          const call = stage === "models" ? () => runtime.models(profile)
            : async () => {
              const model = [...(await runtime.models(profile)).keys()][0]
              return runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "must not send" }] })
            }
          await assert.rejects(call(), (error) => { assert.equal(error.message, code); return true })
        }
        if (stage === "models") await assert.rejects(runtime.models(profile), (error) => { assert.equal(error.message, code); return true })
        assert.equal(visits, stage === "chat" ? 2 : 1)
        assert.equal(dispatches, 0)
        assert.equal(runtime.helpers.size, 0)
        assert.equal(runtime.pool(profile).entries.size, 0)
      } finally { await runtime.dispose(); await context.close() }
    })
  }
}

for (const [status, code] of [[403, "BROWSER_ACCESS_DENIED"], [429, "BROWSER_RATE_LIMITED"]]) {
  test(`cookie navigation ${status} is explained safely and cannot apply a second file or connect`, async () => {
    const context = await browser.newContext()
    let visits = 0, mutations = 0
    const addCookies = context.addCookies.bind(context)
    context.addCookies = async (cookies) => { mutations++; return addCookies(cookies) }
    await context.route("**/*", (route) => {
      if (route.request().url().startsWith("http://127.0.0.1:")) return route.continue()
      if (route.request().url() !== site.url) return route.abort()
      visits++
      return route.fulfill({ status, contentType: "text/html", body: html() })
    })
    const runtime = new BrowserRuntime("duckai", { selectors })
    runtime.context = async () => context
    const cataloguesBefore = runtime.catalogues.size
    try {
      const flow = await runtime.authorize("cookies")
      assert.equal(flow.url, "")
      const helper = context.pages().find((candidate) => candidate.url().startsWith("http://127.0.0.1:"))
      assert.ok(helper)
      const file = JSON.stringify([{ name: "session", value: "synthetic-cookie-not-for-output", domain: "duck.ai", path: "/", secure: true, httpOnly: true }])
      const form = new FormData()
      form.set("cookies", new Blob([file], { type: "application/json" }), "fixture.json")
      const origin = new URL(helperUrl(runtime)).origin
      const response = await fetch(`${helperUrl(runtime)}/cookies`, { method: "POST", headers: { origin }, body: form })
      assert.equal(response.status, 409)
      const text = await response.text()
      assert.match(text, new RegExp(code))
      if (status === 429) {
        // Rate-limit guidance never suggests a fresh profile/session
        // rotation to evade the limit.
        assert.match(text, /do not rotate session, profile or account/)
        assert.doesNotMatch(text, /fresh profile/)
      } else assert.match(text, /fresh profile/)
      assert.match(text, /no second file/i)
      assert.equal(text.includes("synthetic-cookie-not-for-output"), false)
      assert.equal((await fetch(`${helperUrl(runtime)}/cookies`, { method: "POST", headers: { origin }, body: form })).status, 409)
      assert.equal((await fetch(helperUrl(runtime), { method: "POST", headers: { origin } })).status, 409)
      assert.equal(visits, 1)
      assert.equal(mutations, 1)
      assert.equal(runtime.catalogues.size, cataloguesBefore)
      await helper.getByRole("button", { name: "Cancel connection", exact: true }).click()
      await assert.rejects(flow.callback(), /BROWSER_SIGN_IN_CANCELLED/)
    } finally { await runtime.dispose(); await context.close() }
  })
}

test("Duck host cookie option shows an empty enabled field without launching website or Google before import", async () => {
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const helperContext = await browser.newContext()
  const original = BrowserRuntime.prototype.context
  let launches = 0
  BrowserRuntime.prototype.context = async () => { launches++; throw new Error("must-not-launch") }
  const plugin = await defineBrowserProvider("duckai")({}, { existingBrowser: false })
  try {
    const flow = await plugin.auth.methods[1].authorize()
    const page = await helperContext.newPage()
    await page.goto(flow.url)
    assert.equal(await page.locator("textarea").count(), 1)
    assert.equal(await page.locator("textarea").inputValue(), "")
    // The live chat map is complete, so the cookie field is now enabled for
    // an explicit site-only paste. Nothing launches until a valid import.
    assert.equal(await page.locator("textarea").isDisabled(), false)
    assert.equal(await page.locator('input[type="file"], input[type="password"]').count(), 0)
    assert.equal(launches, 0)
    const origin = new URL(flow.url).origin
    assert.equal((await fetch(`${flow.url}/cookies`, { method: "POST", headers: { origin }, body: new URLSearchParams({ cookies: "not accepted" }) })).status, 409)
    assert.equal((await fetch(flow.url, { method: "POST", headers: { origin } })).status, 409)
    assert.equal(launches, 0)
    await page.getByRole("button", { name: "Cancel connection", exact: true }).click()
    await assert.rejects(flow.callback(), /BROWSER_SIGN_IN_CANCELLED/)
  } finally {
    BrowserRuntime.prototype.context = original
    await plugin.dispose()
    await helperContext.close()
  }
})

for (const accept of [false, true]) {
  test(`manual Google CLI ${accept ? "stores only confirmed DOM-ready profile" : "cancels without saving"} with no chat dispatch`, async () => {
    const { runConnection } = await import("../../src/browser/connection-command.mjs")
    const { context, submissions } = await fixture({}, siteById("gemma"))
    const runtime = new BrowserRuntime("gemma", { selectors })
    runtime.context = async () => context
    // Manual-Google CLI is the isolated-profile flow; the default is
    // now the existing-browser tab (which refuses --google precisely),
    // so opt this fixture out in config. Without this the await below
    // never settles and the shard hangs to its 60-minute timeout.
    const configRoot = await mkdtemp(join(process.cwd(), ".ui-google-cli-"))
    await writeFile(join(configRoot, "browser.json"),
      JSON.stringify({ sites: { gemma: { existingBrowser: false } } }))
    const previousConfig = [process.env.MAXROUTER_CONFIG_DIR,
      process.env.MAXROUTER_CONFIG_DIR]
    process.env.MAXROUTER_CONFIG_DIR = configRoot
    let opened
    const helperReady = new Promise((resolve) => { opened = resolve })
    const saved = [], deleted = [], errors = []
    let running
    try {
      running = runConnection("gemma", "google", {
        runtimeFactory: () => runtime,
        saveConnection: async (...args) => { saved.push(args) },
        deleteProfile: async (...args) => { deleted.push(args) },
        log: (text) => { if (text.startsWith("One MaxRouter window is open:")) opened() },
        reportError: (text) => errors.push(text)
      })
      // Fail fast by name if the connection settles before the helper
      // opens, instead of hanging the whole shard.
      await Promise.race([helperReady, running.then((code) => {
        throw new Error(`connection settled (${code}) before helper opened: ${errors.join("; ")}`)
      })])
      // One window: the Confirm tab is already open in this context.
      const page = context.pages().find((candidate) => candidate.url().startsWith("http://127.0.0.1:"))
      assert.ok(page)
      assert.equal(saved.length, 0)
      assert.equal(await page.getByRole("heading", { name: "Manual Google sign-in", exact: true }).count(), 1)
      assert.equal(await page.locator('input[type="file"], input[type="password"]').count(), 0)
      await page.getByRole("button", { name: accept ? "Confirm session and discover models" : "Cancel connection", exact: true }).click()
      assert.equal(await running, accept ? 0 : 1)
      assert.equal(saved.length, accept ? 1 : 0)
      if (accept) {
        assert.equal(saved[0][0], "gemma")
        assert.match(saved[0][1], /^[0-9a-f-]{36}$/)
        assert.equal(errors.length, 0)
      } else assert.match(errors[0], /^BROWSER_SIGN_IN_CANCELLED:/)
      assert.equal(deleted.length, 0)
      assert.equal(submissions.length, 0)
      // Fixture confirmation proves only the local DOM/session contract.
      // No actual Google account, website sign-in or identity is asserted.
    } finally {
      await runtime.dispose()
      await running?.catch(() => {})
      await context.close()
      ;[process.env.MAXROUTER_CONFIG_DIR, process.env.MAXROUTER_CONFIG_DIR] =
        previousConfig
      if (previousConfig[0] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
      if (previousConfig[1] === undefined) delete process.env.MAXROUTER_CONFIG_DIR
      await rm(configRoot, { recursive: true, force: true })
    }
  })
}

test("cookie entry starts no site browser until valid paste, applies before navigation and confirms without chat sends", async () => {
  const target = siteById("gemma")
  const context = await browser.newContext()
  const helperContext = await browser.newContext()
  let launches = 0, visits = 0, unexpectedVisits = 0
  await context.route("**/*", async (route) => {
    const url = route.request().url()
    if (url !== target.url) { unexpectedVisits++; return route.abort() }
    visits++
    assert.equal((await context.cookies(target.url)).some((row) => row.name === "session" && row.value === "fixture-only"), true)
    return route.fulfill({ contentType: "text/html", body: html() })
  })
  const runtime = new BrowserRuntime("gemma", { selectors })
  runtime.context = async () => { launches++; return context }
  try {
    const flow = await runtime.authorize("cookie-paste")
    const page = await helperContext.newPage()
    await page.goto(flow.url)
    assert.equal(launches, 0)
    assert.equal(context.pages().length, 0)
    assert.equal(await page.locator("textarea").inputValue(), "")
    await page.locator("textarea").fill("bad-json")
    await page.getByRole("button", { name: "Apply cookies and open website", exact: true }).click()
    await page.getByRole("link", { name: "Back to connection", exact: true }).waitFor()
    assert.equal(launches, 0)
    await page.getByRole("link", { name: "Back to connection", exact: true }).click()
    assert.equal(await page.locator("textarea").inputValue(), "")
    await page.locator("textarea").fill(JSON.stringify([{ name: "session", value: "fixture-only", domain: "gemmaai.online" }]))
    await page.getByRole("button", { name: "Apply cookies and open website", exact: true }).click()
    // Auto-discovery on import (owner rule 2026-12-22): a valid paste
    // validates + discovers with no Confirm click and no
    // "Back to confirmation" step; the paste field is gone.
    await page.getByText(/Browser connected\. Discovered 2 enabled models\./).waitFor()
    assert.equal(launches, 1)
    assert.equal(visits, 1)
    assert.equal(unexpectedVisits, 0)
    assert.equal(await page.locator("textarea").count(), 0)
    assert.equal(await page.getByRole("button", { name: "Confirm session and discover models", exact: true }).count(), 0)
    const result = await flow.callback()
    assert.equal(result.type, "success")
    assert.equal(visits, 1)
    assert.equal(await context.pages()[0].locator(".answer").count(), 0)
  } finally {
    await runtime.dispose()
    await context.close()
    await helperContext.close()
  }
})

test("Infinall host accepts the value-only fixture and seeds refresh_token before one website navigation", async () => {
  const { defineBrowserProvider } = await import("../../src/browser/provider.mjs")
  const context = await browser.newContext()
  const target = siteById("infinall")
  const token = "fixtureHeader.fixturePayload.fixtureSignature"
  let visits = 0, unexpected = 0, launches = 0
  await context.route("**/*", async (route) => {
    if (route.request().url() !== target.url) { unexpected++; return route.abort() }
    visits++
    const cookies = await context.cookies(target.url)
    assert.equal(cookies.length, 1)
    assert.equal(cookies[0].name, "refresh_token")
    assert.equal(cookies[0].value, token)
    assert.equal(cookies[0].httpOnly, true)
    assert.equal(cookies[0].secure, true)
    return route.fulfill({ contentType: "text/html", body: html() })
  })
  const original = BrowserRuntime.prototype.context
  BrowserRuntime.prototype.context = async () => { launches++; return context }
  // Fixture-only map: no real production mapping or account is supplied.
  const plugin = await defineBrowserProvider("infinall")({}, { selectors, existingBrowser: false })
  try {
    const method = plugin.auth.methods[1]
    assert.equal(method.prompts.length, 1)
    assert.equal(method.prompts[0].validate(token), null)
    assert.equal(launches, 0)
    const flow = await method.authorize({ cookies: token })
    assert.equal(flow.url, "")
    const result = await flow.callback()
    assert.equal(result.type, "success")
    assert.equal(result.refresh, "browser:infinall")
    assert.equal(JSON.stringify(result).includes(token), false)
    assert.deepEqual(await flow.callback(), result)
    assert.equal(launches, 1)
    assert.equal(visits, 1)
    assert.equal(unexpected, 0)
    assert.equal(await context.pages()[0].locator(".answer").count(), 0)
    assert.equal(plugin.auth.methods[0].prompts, undefined)
  } finally {
    BrowserRuntime.prototype.context = original
    await plugin.dispose()
    await context.close()
  }
})

for (const id of ["gemma", "duckai"]) {
  test(`${id}: ten concurrent host model probes use bounded parallel tabs, connected tab never navigated`, async () => {
    // Catalogue must exist on every tab, as on the real site: parallel
    // probe tabs load the same page, not the connected tab's DOM edits.
    const { context, page, submissions } = await fixture({ modelCount: 10 }, siteById(id))
    const runtime = new BrowserRuntime(id, { selectors: id === "g4f" ? g4fSelectors : selectors, timeoutMs: 60000 })
    runtime.context = async () => context
    const newPage = context.newPage.bind(context), goto = page.goto.bind(page)
    let created = 0, navigated = 0
    context.newPage = async (...args) => { created++; return newPage(...args) }
    page.goto = async () => { navigated++; throw new Error("unexpected-navigation") }
    const profile = newProfileId()
    try {
      const models = [...(await runtime.models(profile)).keys()]
      const results = await Promise.all(models.map((model) => runtime.chatTurn(profile, { model, max_tokens: 16, messages: [{ role: "user", content: "same harmless fixture probe" }] })))
      assert.equal(results.length, 10)
      assert.equal(submissions.length, 10)
      assert.deepEqual(submissions.map((row) => row.model).sort(),
        Array.from({ length: 10 }, (_, i) => `value-${i}`).sort())
      assert.ok(results.every((result) => result.text === "Fixture answer"))
      // Owner-directed: probes get their own tabs in the same isolated
      // window; the connected tab itself is never navigated, and total
      // tabs stay bounded by the conversation pool.
      assert.ok(created >= 1 && created <= 10, `bounded probe tabs, created=${created}`)
      assert.equal(navigated, 0)
      assert.ok(context.pages().includes(page))
      assert.ok(context.pages().length <= 9, `tabs bounded, pages=${context.pages().length}`)
      await runtime.models(profile)
    } finally {
      context.newPage = newPage
      page.goto = goto
      await runtime.dispose()
      await context.close()
    }
  })
}

for (const id of ["gemma", "duckai"]) {
  test(`${id}: closing the connected tab never creates a replacement tab or context`, async () => {
    const { context, page, submissions } = await fixture({}, siteById(id))
    const runtime = new BrowserRuntime(id, { selectors })
    let contexts = 0
    runtime.context = async () => { contexts++; return context }
    const profile = newProfileId()
    try {
      const model = [...(await runtime.models(profile)).keys()][0]
      const before = contexts
      await page.close()
      await assert.rejects(runtime.models(profile, undefined, { forceRefresh: true }), /BROWSER_SESSION_TAB_CLOSED/)
      await assert.rejects(runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "do not reopen" }] }), /BROWSER_SESSION_TAB_CLOSED/)
      assert.equal(contexts, before)
      assert.equal(context.pages().length, 0)
      assert.equal(submissions.length, 0)
    } finally { await runtime.dispose(); await context.close() }
  })
  test(`${id}: an uncertain generation keeps its tab, is never replayed, independent probe uses its own tab`, async () => {
    const { context, page, submissions } = await fixture({ neverDone: true }, siteById(id))
    const runtime = new BrowserRuntime(id, { selectors, timeoutMs: 12000, turnTimeoutMs: 180000 })
    runtime.context = async () => context
    const profile = newProfileId()
    try {
      const [a, b] = [...(await runtime.models(profile)).keys()]
      const request = { model: a, messages: [{ role: "user", content: "single uncertain fixture" }] }
      await assert.rejects(runtime.chatTurn(profile, request), /BROWSER_RESPONSE_TIMEOUT/)
      assert.equal(page.isClosed(), false)
      // Same model, identical probe: never replayed without evidence.
      await assert.rejects(runtime.chatTurn(profile, request), /BROWSER_TURN_UNCERTAIN/)
      assert.equal(submissions.length, 1)
      // A different model's explicit test is not a replay of model
      // a's uncertain turn (owner v0.1.8 round 2: one slow model
      // bricked all six). It dispatches on its own parallel tab and
      // neither replays nor clears the uncertain generation.
      await assert.rejects(runtime.chatTurn(profile, { ...request, model: b }), /BROWSER_RESPONSE_TIMEOUT/)
      assert.equal(submissions.length, 2)
      // Connected tab untouched by either probe tab's generation.
      assert.equal(page.isClosed(), false)
      assert.equal(await page.locator("#busy").isVisible(), false)
    } finally { await runtime.dispose(); await context.close() }
  })
}

test("per-agent own tabs keep exact caches and continuations isolated between agents", async () => {
  const { context, page, submissions } = await fixture()
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const a = "a".repeat(64), b = "b".repeat(64)
    const messages = [{ role: "user", content: "planner fixture" }]
    const first = await runtime.chatTurn(profile, { model, messages }, undefined, { key: "planner", agent: a })
    const second = await runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "reviewer fixture" }] }, undefined, { key: "reviewer", agent: b })
    assert.equal((await runtime.chatTurn(profile, { model, messages }, undefined, { key: first.conversationId, agent: a })).cached, true)
    // Own tab per conversation: the reviewer's chat no longer
    // detaches the planner's thread, so its exact continuation
    // sends only the new turn on the planner tab.
    const plannerNext = await runtime.chatTurn(profile, { model, messages: [...messages, { role: "assistant", content: first.text }, { role: "user", content: "planner followup" }] }, undefined, { key: first.conversationId, agent: a })
    assert.equal(plannerNext.conversationId, first.conversationId)
    const next = await runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "reviewer fixture" }, { role: "assistant", content: second.text }, { role: "user", content: "reviewer followup" }] }, undefined, { key: second.conversationId, agent: b })
    assert.equal(next.conversationId, second.conversationId)
    assert.equal(submissions.length, 4)
    assert.ok(submissions[2].prompt.includes("planner followup"))
    assert.equal(submissions[3].prompt.includes("planner"), false)
    await runtime.closeConversation(profile, second.conversationId, b)
    assert.equal(context.pages().length, 2) // anchor/catalogue plus planner tab
    assert.ok(context.pages().includes(page))
  } finally { await runtime.dispose(); await context.close() }
})

test("Gemma production custom picker selects all ten models on bounded parallel tabs", async () => {
  const { context, page, submissions } = await gemmaProductionFixture({ markerReplies: true })
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 60000 })
  runtime.context = async () => context
  const newPage = context.newPage.bind(context), goto = page.goto.bind(page)
  page.goto = async () => { throw new Error("unexpected-navigation") }
  const profile = newProfileId()
  try {
    const models = [...(await runtime.models(profile)).values()]
    assert.equal(models.length, 10)
    const results = await Promise.all(models.map(({ id }) => runtime.chatTurn(profile, { model: id, max_tokens: 16, messages: [{ role: "user", content: "same synthetic picker probe" }] })))
    assert.ok(results.every(({ text }) => text === "ORCHID"))
    assert.deepEqual(submissions.map(({ model }) => model).sort(), models.map(({ name }) => name).sort())
    assert.ok(context.pages().includes(page))
    assert.ok(context.pages().length <= 9)
  } finally {
    context.newPage = newPage
    page.goto = goto
    await runtime.dispose()
    await context.close()
  }
})

test("Gemma round two dispatches on a safe warm tab when its recorded tab closes", async () => {
  const { context, page, submissions } = await gemmaProductionFixture({ markerReplies: true })
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 20000 })
  const profile = newProfileId()
  runtime.context = async () => { runtime.contexts.set(profile, context); return context }
  try {
    const models = [...(await runtime.models(profile)).values()]
    const request = (model) => ({ model: model.id, max_tokens: 16,
      messages: [{ role: "user", content: "same harmless fixture probe" }] })
    const first = await runtime.chatTurn(profile, request(models[0]))
    assert.equal(first.text, "ORCHID")
    const afterRoundOne = runtime.stateCounts(profile)
    assert.equal(afterRoundOne.entries, 1)
    assert.equal(afterRoundOne.warmPages, 1)
    assert.equal(afterRoundOne.uncertain, 0)
    assert.equal(afterRoundOne.pages, 2)
    await page.close()
    const closedState = runtime.stateCounts(profile)
    assert.equal(closedState.entries, 1)
    assert.equal(closedState.warmPages, 1)
    assert.equal(closedState.uncertain, 0)
    assert.equal(closedState.pages, 1)
    // Force the failing stage to rediscover from the surviving warm page,
    // rather than relying only on the previous round's cached catalogue.
    runtime.invalidateCatalogues(profile)
    const second = await runtime.chatTurn(profile, request(models[1]))
    assert.equal(second.text, "ORCHID")
    assert.equal(submissions.length, 2, "both rounds dispatched exactly once")
    assert.deepEqual(submissions.map(({ model }) => model), [models[0].name, models[1].name])
    assert.equal(runtime.stateCounts(profile).uncertain, 0)
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

test("Gemma Test Models wait for fresh-tab hydration before the single dispatch", async () => {
  const { context, submissions } = await gemmaProductionFixture({ markerReplies: true })
  const runtime = new BrowserRuntime("gemma", { timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const models = await runtime.models(profile)
    const model = [...models.values()][0]
    const startedAt = Date.now()
    const pending = runtime.chatTurn(profile, {
      model: model.id, max_tokens: 16,
      messages: [{ role: "user", content: "hi" }]
    })
    await new Promise((resolve) => setTimeout(resolve, 4000))
    assert.equal(submissions.length, 0, "Gemma's visible composer must not be mistaken for a hydrated send path")
    const result = await pending
    assert.equal(result.text, "ORCHID")
    assert.equal(submissions.length, 1, "the host probe dispatches exactly once after hydration")
    assert.ok(Date.now() - startedAt >= GEMMA_HYDRATION_SETTLE_MS - 500)
  } finally {
    await runtime.dispose()
    await context.close()
  }
})

for (const id of ["duckai", "g4f"]) test(`${id}: a pre-submit UI failure keeps the resumable session so the same request can retry safely`, async () => {
  const { context, page, submissions } = await fixture({}, siteById(id))
  const runtime = new BrowserRuntime(id, { selectors: id === "g4f" ? g4fSelectors : selectors, timeoutMs: 60000 })
  runtime.context = async () => context
  const originalSendTurn = runtime.sendTurn.bind(runtime)
  let rejectBeforeSubmit = true
  runtime.sendTurn = async (target, options) => {
    if (rejectBeforeSubmit) {
      rejectBeforeSubmit = false
      await target.locator("#send").evaluate((send) => { send.disabled = true })
    }
    return originalSendTurn(target, options)
  }
  const profile = newProfileId()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const request = { model, messages: [{ role: "user", content: "retry only because no Send occurred" }] }
    await assert.rejects(runtime.chatTurn(profile, request, undefined, { key: "pre-submit-session" }), /BROWSER_SEND_DISABLED/)
    assert.equal(submissions.length, 0)
    // Durable keyed turn: the pre-dispatch failure keeps its entry
    // and conversation tab (plus the anchor) so the exact turn
    // resumes; nothing was dispatched and no second entry exists.
    assert.equal(context.pages().length, 2)
    assert.equal(runtime.pool(profile).entries.size, 1)
    assert.equal(runtime.pool(profile).usedScopes.size, 1)
    for (const open of context.pages())
      await open.locator("#send").evaluate((send) => { send.disabled = false })
    const retried = await runtime.chatTurn(profile, request, undefined, { key: "pre-submit-session" })
    assert.equal(retried.text, "Fixture answer")
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].prompt.includes("retry only because no Send occurred"), true)
  } finally { await runtime.dispose(); await context.close() }
})

test("cancelling a submitted probe never retries or clears its generation; connected tab preserved", async () => {
  const { context, page, submissions } = await fixture({ neverDone: true })
  const runtime = new BrowserRuntime("duckai", { selectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const profile = newProfileId(), controller = new AbortController()
  try {
    const model = [...(await runtime.models(profile)).keys()][0]
    const request = { model, messages: [{ role: "user", content: "cancel this synthetic turn" }] }
    const pending = runtime.chatTurn(profile, request, controller.signal)
    for (let waited = 0; submissions.length === 0 && waited < 10_000; waited += 25)
      await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(submissions.length, 1)
    controller.abort()
    await assert.rejects(pending, { name: "AbortError" })
    await runtime.models(profile)
    await assert.rejects(runtime.chatTurn(profile, request), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(submissions.length, 1)
    assert.equal(page.isClosed(), false)
    assert.equal(await page.locator("#busy").isVisible(), false)
  } finally { await runtime.dispose(); await context.close() }
})

for (const id of ["gemma", "duckai"]) for (const [status, code] of [[403, "BROWSER_ACCESS_DENIED"], [429, "BROWSER_RATE_LIMITED"]]) {
  test(`${id}: connected-tab document ${status} is retained as a stop, never reloaded as a model probe`, async () => {
    const { navigateSite } = await import("../../src/browser/navigation.mjs")
    const context = await browser.newContext()
    const target = siteById(id)
    let visits = 0
    await context.route("**/*", (route) => {
      if (route.request().url() !== target.url) return route.abort()
      visits++
      return route.fulfill({ status, contentType: "text/html", body: html() })
    })
    const page = await context.newPage()
    const runtime = new BrowserRuntime(id, { selectors })
    runtime.context = async () => context
    const profile = newProfileId()
    try {
      await assert.rejects(navigateSite(page, target), new RegExp(code))
      await assert.rejects(runtime.models(profile), new RegExp(code))
      await assert.rejects(runtime.models(profile), new RegExp(code))
      assert.equal(visits, 1)
      assert.deepEqual(context.pages(), [page])
    } finally { await runtime.dispose(); await context.close() }
  })
}

test("Duck production checked custom picker selects each requested UI identity on bounded parallel tabs", async () => {
  const { context, page } = await fixture()
  const selected = []
  await context.exposeBinding("recordDuckFixture", (_source, model) => selected.push(model))
  // Production-shaped DOM served from the route so every probe tab
  // loads it, as on the real site, instead of mutating one tab's DOM.
  const body = `<!doctype html><textarea name="user-prompt"></textarea><button type="submit" aria-label="Ask" disabled>Ask</button>
    <button>New Chat</button><button aria-label="Stop generating" hidden>Stop</button>
    <button data-testid="model-picker-button">Models</button><section id="duck-options" hidden>
    <button role="menuitemradio" data-testid="fixture-a" aria-checked="true">Fixture A</button>
    <button role="menuitemradio" data-testid="fixture-b" aria-checked="false">Fixture B</button>
    <button role="menuitemradio" data-testid="fixture-c" aria-checked="false">Fixture C</button>
    <button role="menuitemradio" data-testid="locked" disabled>Locked</button></section><main></main>
    <script>
    const input = document.querySelector('textarea'), send = document.querySelector('[aria-label="Ask"]')
    const busy = document.querySelector('[aria-label="Stop generating"]'), menu = document.getElementById('duck-options')
    document.querySelector('[data-testid="model-picker-button"]').onclick = () => menu.hidden = false
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true })
    document.querySelectorAll('[role="menuitemradio"]').forEach(option => option.onclick = () => {
      document.querySelectorAll('[role="menuitemradio"]').forEach(row => row.setAttribute('aria-checked', String(row === option)))
      menu.hidden = true
    })
    input.oninput = () => send.disabled = !input.value.trim()
    document.querySelector('button:not([aria-label]):not([data-testid])').onclick = () => {
      document.querySelector('main').replaceChildren(); input.value = ''; send.disabled = true
    }
    send.onclick = () => {
      window.recordDuckFixture(document.querySelector('[aria-checked="true"]').getAttribute('data-testid'))
      busy.hidden = false
      const echo = document.createElement('div'); echo.className = 'user-echo'; echo.textContent = input.value; document.querySelector('main').append(echo); input.value = ''
      document.querySelector('main').insertAdjacentHTML('beforeend', '<article><h3 data-response-heading="active">Duck.ai said</h3><div><div class="space-y-4 whitespace-normal">Partial</div></div></article>')
      setTimeout(() => { document.querySelector('main article:last-child .space-y-4').textContent = 'Synthetic duck answer'; busy.hidden = true }, 350)
    }
    </` + `script>`
  await context.route("**/*", (route) => route.request().url() === site.url
    ? route.fulfill({ contentType: "text/html", body }) : route.abort())
  await page.goto(site.url)
  const runtime = new BrowserRuntime("duckai", { timeoutMs: 20000 }) // production selectors
  runtime.context = async () => context
  const goto = page.goto.bind(page)
  page.goto = async () => { throw new Error("unexpected-navigation") }
  try {
    const profile = newProfileId()
    const models = [...(await runtime.models(profile)).keys()]
    assert.equal(models.length, 3)
    const replies = await Promise.all(models.map((model) => runtime.chatTurn(profile, { model, messages: [{ role: "user", content: "same synthetic duck model probe" }] })))
    assert.ok(replies.every(({ text }) => text === "Synthetic duck answer"))
    assert.deepEqual(selected.sort(), ["fixture-a", "fixture-b", "fixture-c"])
    assert.ok(context.pages().includes(page))
    assert.ok(context.pages().length <= 4)
  } finally {
    page.goto = goto
    await runtime.dispose()
    await context.close()
  }
})

test("visible CAPTCHA frame blocks dispatch precisely and is never solved", async () => {
  const { context, page, submissions } = await fixture()
  try {
    await page.locator("body").evaluate((body) =>
      body.insertAdjacentHTML("beforeend", '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor" width="300" height="80"></iframe>'))
    await assert.rejects(sendChat(page, site, selectors, { prompt: "one turn", timeoutMs: 20000 }), /BROWSER_CAPTCHA_REQUIRED/)
    assert.equal(submissions.length, 0)
    // Human clears it in the browser; the same turn then sends exactly once.
    await page.locator("iframe").evaluate((node) => node.remove())
    const answer = await sendChat(page, site, selectors, { prompt: "one turn", timeoutMs: 20000 })
    assert.equal(answer, "Fixture answer")
    assert.equal(submissions.length, 1)
  } finally { await context.close() }
})

test("agent-coding fixture: large code payload, long code answer, exact follow-up", async () => {
  const { context, page, submissions } = await fixture()
  try {
    const code = "```ts\n" + Array.from({ length: 800 }, (_, i) => `export const v${i} = compute(${i})`).join("\n") + "\n```"
    await page.locator("#send").evaluate((send) => {
      send.onclick = () => {
        window.recordSubmit({ prompt: document.getElementById("prompt").value })
        const busy = document.getElementById("busy")
        busy.hidden = false
        const answer = document.createElement("div"); answer.className = "answer"
        answer.textContent = "```ts\n" + Array.from({ length: 400 }, (_, i) => `export const r${i} = ${i}`).join("\n") + "\n```"
        document.getElementById("answers").append(answer)
        setTimeout(() => { busy.hidden = true }, 300)
      }
    })
    const first = await sendChat(page, site, selectors, { prompt: `Review:\n${code}`, timeoutMs: 15_000 })
    expectCode(first)
    function expectCode(text) {
      if (!text.includes("export const r399 = 399") || !text.startsWith("```ts")) throw new Error("long code answer truncated")
    }
    assert.equal(submissions[0].prompt, `Review:\n${code}`)
    const { createHash } = await import("node:crypto")
    const hashes = [createHash("sha256").update(first.trim()).digest("hex")]
    const second = await sendChat(page, site, selectors, {
      prompt: "Add tests keeping every parameter exact", timeoutMs: 15_000,
      expectedAnswers: 1, expectedAnswerHashes: hashes
    })
    expectCode(second)
    assert.equal(submissions.length, 2)
    assert.equal(submissions[1].prompt, "Add tests keeping every parameter exact")
  } finally { await context.close() }
})

// Owner report 2026-12-14, round 2 bricking: Magpie fires 4 model
// tests concurrently (semaphore 4, per-probe timeout, identical "hi"
// probe). A probe aborted after submit used to mark the identical
// fingerprint uncertain, so the rest of round 1 and ALL of round 2
// failed instantly with BROWSER_TURN_UNCERTAIN and no request reached
// the website. Two consecutive rounds must both send.
test("two Magpie model-test rounds both reach the website, no uncertain poisoning", async () => {
  const { context, submissions } = await fixture({ customPicker: true, generationMs: 3000 })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 120_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const names = CUSTOM_MODELS.slice(0, 4)
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const results = await Promise.all(names.map(async (name) => {
        try {
          const result = await runtime.chatTurn(profile,
            { model: byName[name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(30_000))
          return result.text
        } catch (error) { return String(error?.message || error).split(":")[0] }
      }))
      assert.ok(submissions.length - before >= 3, `round ${round} requests must reach the website`)
      assert.ok(!results.includes("BROWSER_TURN_UNCERTAIN"), `round ${round} must not be poisoned: ${results}`)
      assert.equal(results[0], "OK")
      assert.equal(results[1], "OK")
    }
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// A host that instantiates the plugin per model test must not drive
// the one connected tab concurrently from several runtime instances:
// shared per-site coordination serializes them (before: most probes
// failed instantly with BROWSER_CATALOGUE_UNAVAILABLE, one reached).
test("fresh runtime per model test serializes on the shared tab", async () => {
  const { context, submissions } = await fixture({ customPicker: true, generationMs: 800 })
  const profile = newProfileId()
  const warm = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 60_000 })
  warm.context = async () => context
  try {
    const listed = await warm.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const names = CUSTOM_MODELS.slice(0, 4)
    const results = await Promise.all(names.map((name) => {
      const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 60_000 })
      runtime.context = async () => context
      return runtime.chatTurn(profile,
        { model: byName[name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
        AbortSignal.timeout(60_000))
    }))
    assert.deepEqual(results.map((result) => result.text), ["OK", "OK", "OK", "OK"])
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), [0, 1, 2, 3])
  } finally { await warm.dispose().catch(() => {}); await context.close() }
})

// With no completed warm probe to reuse, a closed connected tab remains
// a retained stop. A same-origin tab the user explicitly reopens is
// unmanaged: never adopted or navigated (H44-3); an explicit model
// refresh opens MaxRouter's own managed catalogue tab instead.
test("user-reopened same-origin tab is never adopted after the connected tab closes", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, generationMs: 800 })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const probe = (name) => ({ model: byName[name], max_tokens: 16, messages: [{ role: "user", content: "hi" }] })
    await page.close()
    await assert.rejects(runtime.chatTurn(profile, probe("Model A")), /BROWSER_SESSION_TAB_CLOSED/)
    const reopened = await context.newPage()
    await reopened.goto(site.url)
    await assert.rejects(runtime.chatTurn(profile, probe("Model B")), /BROWSER_SESSION_TAB_CLOSED/)
    assert.deepEqual(submissions, [])
    runtime.contexts.set(profile, context)
    await runtime.models(profile, undefined, { forceRefresh: true })
    assert.notEqual(runtime.cataloguePages.get(profile), reopened)
    assert.equal((await runtime.chatTurn(profile, probe("Model B"))).text, "OK")
    assert.deepEqual(submissions.map((entry) => entry.model), [1])
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Owner screenshots 2026-12-14: after the first answer the Duck.ai
// tab sits on the existing-conversation page (Reply composer, heading,
// NO visible model picker). Strict discovery there failed every later
// test instantly with 502 BROWSER_LAYOUT_CHANGED and zero sends; round
// 2 was 6/6 that error. The conversation page must be a valid starting
// state: fresh chat first, then validate/discover on the fresh page.
test("post-answer conversation layout: 6-model round and second round all send", async () => {
  const { context, submissions } = await fixture({ customPicker: true, conversationLayout: true, generationMs: 800 })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      // Cold catalogue each round: discovery itself must survive
      // starting from the post-answer conversation page.
      runtime.invalidateCatalogues(profile)
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          out[i] = await runtime.chatTurn(profile,
            { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(60_000))
        }
      }
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()])
      assert.deepEqual(out.map((result) => result.text), CUSTOM_MODELS.map(() => "OK"))
      assert.equal(submissions.length - before, 6, `round ${round} every request reached the website`)
      // Explicit model refresh on the conversation page also recovers.
      const refreshed = await runtime.models(profile)
      assert.equal(refreshed.size, 6)
    }
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5])
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Owner evidence on v0.1.3: round 1 five of six failed, round 2 six of
// six, always `BROWSER_LAYOUT_CHANGED: stage new-chat`, zero later sends.
// At a wide viewport Duck.ai's conversation page has exactly one visible
// New Chat button; in the owner's narrower plugin window the sidebar is
// collapsed (button hidden) or a second control appears (count 2), so
// uniqueVisible(stage "new-chat") killed every later probe. freshChat
// must fall back to navigating the same tab to the site's own home URL
// and then prove the fresh page empty/idle, never guessing a selector.
async function twoModelTestRounds(fixtureOptions, modelCount = 6, roundSelectors = customSelectors) {
  const { context, submissions } = await fixture(fixtureOptions)
  const runtime = new BrowserRuntime("duckai", { selectors: roundSelectors, timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const names = CUSTOM_MODELS.slice(0, modelCount)
    for (let round = 1; round <= 2; round++) {
      runtime.invalidateCatalogues(profile)
      const before = submissions.length
      const out = new Array(names.length)
      let next = 0
      const worker = async () => {
        while (next < names.length) {
          const i = next++
          out[i] = await runtime.chatTurn(profile,
            { model: byName[names[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(60_000))
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      assert.deepEqual(out.map((result) => result.text), names.map(() => "OK"), `round ${round} all answer`)
      assert.equal(submissions.length - before, names.length, `round ${round} every request reached the website`)
    }
    assert.deepEqual(submissions.map((entry) => entry.model).sort(),
      [...names.keys(), ...names.keys()].sort())
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
}
test("collapsed sidebar after answer: two 6-model rounds all send via home navigation", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, newChatAfterAnswer: "hidden", generationMs: 300 })
})
test("duplicated New Chat after answer: two 6-model rounds all send via home navigation", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, newChatAfterAnswer: "duplicate", generationMs: 300 })
})
test("New Chat never visible (narrow window): discovery and two rounds still send", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, newChatHiddenAlways: true, generationMs: 300 }, 4)
})

// Owner v0.1.4: page refreshes home on the second test, requests never
// reach the site, banner BROWSER_LAYOUT_CHANGED stage new-chat. The
// narrow home page breaks assertReady/waitEmptyChat uniqueness after
// the navigation fallback: Send hidden until typing, and/or duplicated
// composer/send controls (one usable in viewport, one off-viewport).
// Owner v0.1.10 banner: stage send-and-wait inner send composer=1
// send=0 new-chat=1 model-trigger=1 viewport=1280x585, composer filled,
// blue send arrow visible. Live evidence: the arrow's accessible name
// is "Send", not "Ask", and the empty composer has no send button at
// all. Production map send selector must dispatch both rounds.
test("duck send label: empty composer has no send, filled reveals Send, two 6-model rounds all send", async () => {
  await twoModelTestRounds(
    { customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 300 },
    6, { ...customSelectors, send: siteById("duckai").selectors.send })
})
// Owner v0.1.11 endurance: rounds 1-2 exact, rounds 4-5 zero requests
// reached the site. Six consecutive rounds through the real runtime
// (parallel keyless probes, warm tabs, warm catalogue cache,
// production Send selector) must dispatch every round, with pool /
// warm-tab / page counts staying bounded — no exhaustion wedge.
test("endurance: six 6-model rounds all dispatch, state stays bounded", async () => {
  const { context, submissions } = await fixture(
    { customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 150 })
  const runtime = new BrowserRuntime("duckai",
    { selectors: { ...customSelectors, send: siteById("duckai").selectors.send }, timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 6; round++) {
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(60_000))).text
          } catch (error) { out[i] = String(error?.message || error).slice(0, 160) }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer: ${out}`)
      assert.equal(submissions.length - before, 6, `round ${round} every probe dispatched`)
      const pool = runtime.pool(profile)
      assert.ok(context.pages().length <= 5, `round ${round} pages bounded: ${context.pages().length}`)
      assert.ok(pool.entries.size <= 8, `round ${round} entries bounded: ${pool.entries.size}`)
      assert.ok(pool.warmPages.size <= 4, `round ${round} warm bounded: ${pool.warmPages.size}`)
      assert.equal(pool.uncertain.size, 0, `round ${round} no uncertain residue`)
      assert.equal(runtime.probeLanes.get(profile), undefined, `round ${round} lane drained`)
    }
    assert.equal(submissions.length, 36)
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Mixed endurance: probe rounds interleaved with keyed agent turns on
// one session (memory continuity). The agent follow-up runs on the
// conversation page, where Duck.ai's Reply composer has NO model
// picker button (live evidence 2026-12-16); continuation must not die
// model-trigger layout-changed there.
test("endurance mixed: probe rounds interleaved with agent continuation", async () => {
  const { context, submissions } = await fixture(
    { customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 150 })
  const runtime = new BrowserRuntime("duckai",
    { selectors: { ...customSelectors, send: siteById("duckai").selectors.send }, timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const agentMessages = []
    for (let round = 1; round <= 3; round++) {
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          out[i] = (await runtime.chatTurn(profile,
            { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(60_000))).text
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} probes answer`)
      assert.equal(submissions.length - before, 6, `round ${round} probes dispatched`)
      agentMessages.push({ role: "user", content: `agent turn ${round}` })
      const agentBefore = submissions.length
      const reply = await runtime.chatTurn(profile,
        { model: byName[CUSTOM_MODELS[0]], messages: [...agentMessages] },
        AbortSignal.timeout(60_000), { key: "agent-session-1" })
      assert.equal(reply.text, "OK", `agent turn ${round} answers`)
      assert.equal(submissions.length - agentBefore, 1, `agent turn ${round} dispatched exactly once`)
      agentMessages.push({ role: "assistant", content: reply.text })
    }
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Endurance with the site pushing back mid-way (owner shape: rounds
// 1-2 exact, then nothing reaches the site): an interactive challenge
// on dispatch 13 pauses dispatches site-wide; the human solves it
// after the host per-probe timeout has fired. Queued probes must not
// vanish on that timeout — like filled probes, they dispatch once
// after the solve and record completion — and the next round must
// dispatch normally. Caller errors during the pause must name the
// stage and the waiting challenge (sniffer), not a bare timeout.
test("endurance challenge at dispatch 13: queued probes survive host timeout, next round dispatches", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 150,
    challengeOnDispatch: 13, challengeSolveMs: 20_000
  })
  const runtime = new BrowserRuntime("duckai",
    { selectors: { ...customSelectors, send: siteById("duckai").selectors.send }, timeoutMs: 60_000, captchaWaitMs: 120_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  const runRound = async (hostTimeoutMs) => {
    const out = new Array(CUSTOM_MODELS.length)
    let next = 0
    const worker = async () => {
      while (next < CUSTOM_MODELS.length) {
        const i = next++
        try {
          out[i] = { text: (await runtime.chatTurn(profile,
            { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(hostTimeoutMs))).text }
        } catch (error) {
          out[i] = { error: String(error?.message || error).split(":")[0],
            stage: error?.browserStage || null, challengeWaiting: !!error?.challengeWaiting,
            stateDetail: error?.stateDetail || null }
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return out
  }
  let byName
  try {
    const listed = await runtime.models(profile)
    byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const out = await runRound(60_000)
      assert.deepEqual(out.map((r) => r.text), CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer`)
      assert.equal(submissions.length - before, 6, `round ${round} dispatched`)
    }
    const round3 = await runRound(12_000)
    console.log(`endurance challenge round3: dispatched=${submissions.length} results=${JSON.stringify(round3)}`)
    assert.ok(round3.some((r) => r.challengeWaiting && r.stage),
      `round 3 caller errors name stage + waiting challenge: ${JSON.stringify(round3)}`)
    assert.ok(round3.some((r) => r.stateDetail),
      `round 3 caller errors carry sniffer state counts: ${JSON.stringify(round3)}`)
    // Human solves at +20 s; every round-3 probe must still dispatch
    // exactly once in the background (18 total), none dropped queued.
    const deadline = Date.now() + 75_000
    while (submissions.length < 18 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(submissions.length, 18,
      `all round-3 probes dispatched after solve, got ${submissions.length}`)
    while (runtime.probeLanes.get(profile)?.active)
      await new Promise((resolve) => setTimeout(resolve, 500))
    const before = submissions.length
    const round4 = await runRound(60_000)
    assert.deepEqual(round4.map((r) => r.text), CUSTOM_MODELS.map(() => "OK"),
      `round 4 all answer after solve: ${JSON.stringify(round4)}`)
    assert.equal(submissions.length - before, 6, "round 4 dispatched")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Owner v0.1.12 Luna red-X: five models green, default GPT-6 Luna
// red, manual Luna request answers. Production-shaped page (above)
// with Luna generating past the host per-probe timeout while the
// others answer fast. Round 1 must name the cause in the sniffer
// (ans=0 busy=1: still generating, not an extraction miss), the
// single-turn probe must reach the site raw ("hi", no transcript
// wrapper), picker cycles stay at two per probe despite abbreviated
// trigger labels, round 2 is served the late-landed answer exactly
// once without replay, and round 3 dispatches Luna fresh again.
test("duck production: slow default Luna times out named, late answer served once, then fresh", async () => {
  const { context, submissions } = await fixture({ duckProduction: true, lunaMs: 45_000, otherMs: 200 })
  const runtime = new BrowserRuntime("duckai", { timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  const runRound = async (hostTimeoutMs) => {
    const out = new Array(DUCK_MODELS.length)
    let next = 0
    const worker = async () => {
      while (next < DUCK_MODELS.length) {
        const i = next++
        try {
          out[i] = { text: (await runtime.chatTurn(profile,
            { model: byName[DUCK_MODELS[i].name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(hostTimeoutMs))).text }
        } catch (error) {
          out[i] = { error: String(error?.message || error).split(":")[0],
            stage: error?.browserStage || null, snifferDetail: error?.snifferDetail || null,
            counts: error?.snifferSnapshot?.counts || null }
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return out
  }
  let byName
  try {
    const listed = await runtime.models(profile)
    assert.deepEqual([...listed.values()].map((model) => model.name),
      DUCK_MODELS.map((model) => model.name), "catalogue excludes disabled PLUS option")
    byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const round1 = await runRound(20_000)
    console.log(`duck production round1: dispatched=${submissions.length} results=${JSON.stringify(round1)}`)
    assert.equal(submissions.length, 6, "round 1 every probe dispatched")
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), [0, 1, 2, 3, 4, 5])
    assert.ok(submissions.every((entry) => entry.prompt === "hi"),
      `single-turn probe reaches the site raw, got ${JSON.stringify(submissions.map((e) => e.prompt))}`)
    assert.deepEqual(round1.slice(1).map((r) => r.text), DUCK_MODELS.slice(1).map(() => "OK"),
      `round 1 other five answer: ${JSON.stringify(round1)}`)
    assert.ok(round1[0].error, `round 1 Luna host-times-out: ${JSON.stringify(round1[0])}`)
    assert.equal(round1[0].stage, "send-and-wait")
    assert.equal(round1[0].counts?.busy, 1, `sniffer names still-generating: ${JSON.stringify(round1[0])}`)
    assert.equal(round1[0].counts?.assistant, 0)
    assert.match(round1[0].snifferDetail || "", /ans=0 busy=1 err=0/)
    const pickerOpens = await Promise.all(context.pages().map((page) =>
      page.evaluate(() => window.__pickerOpens || 0).catch(() => 0)))
    assert.ok(Math.max(...pickerOpens) <= 2,
      `picker cycles bounded despite abbreviated labels: ${pickerOpens}`)
    const before2 = submissions.length
    const round2 = await runRound(60_000)
    console.log(`duck production round2: dispatched=${submissions.length - before2} results=${JSON.stringify(round2)}`)
    assert.deepEqual(round2.map((r) => r.text), DUCK_MODELS.map(() => "OK"),
      `round 2 all answer: ${JSON.stringify(round2)}`)
    assert.equal(submissions.slice(before2).filter((entry) => entry.model === 0).length, 0,
      "round 2 Luna served the late-landed answer, not replayed")
    assert.equal(submissions.length - before2, 5, "round 2 other five dispatch fresh")
    const before3 = submissions.length
    const round3 = await runRound(20_000)
    console.log(`duck production round3: dispatched=${submissions.length - before3} results=${JSON.stringify(round3)}`)
    assert.equal(submissions.slice(before3).filter((entry) => entry.model === 0).length, 1,
      "round 3 Luna dispatches fresh again (undelivered serve was exactly once)")
    assert.deepEqual(round3.slice(1).map((r) => r.text), DUCK_MODELS.slice(1).map(() => "OK"))
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Owner rounds 5-6 zero dispatch: eight consecutive production-shape
// rounds must dispatch every model every round with bounded state —
// no entries/warm/page exhaustion wedge.
test("duck production endurance: eight 6-model rounds all dispatch, state bounded", async () => {
  const { context, submissions } = await fixture({ duckProduction: true, lunaMs: 150, otherMs: 150 })
  const runtime = new BrowserRuntime("duckai", { timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 8; round++) {
      const before = submissions.length
      const out = new Array(DUCK_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < DUCK_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[DUCK_MODELS[i].name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(60_000))).text
          } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      const dispatched = submissions.slice(before)
      console.log(`duck endurance round ${round}: dispatched=${dispatched.length} perModel=${DUCK_MODELS.map((_, i) => dispatched.filter((e) => e.model === i).length).join("/")} out=${out.join(",")}`)
      assert.deepEqual(out, DUCK_MODELS.map(() => "OK"), `round ${round} all answer`)
      assert.equal(dispatched.length, 6, `round ${round} every probe dispatched`)
      const pool = runtime.pool(profile)
      assert.ok(context.pages().length <= 5, `round ${round} pages bounded`)
      assert.ok(pool.entries.size <= 8, `round ${round} entries bounded: ${pool.entries.size}`)
      assert.ok(pool.warmPages.size <= 4, `round ${round} warm bounded`)
      assert.equal(pool.uncertain.size, 0, `round ${round} no uncertain residue`)
    }
    assert.equal(submissions.length, 48)
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Site pushback variants beyond interactive CAPTCHA: a busy marker
// that never detaches for the default model, a thinking panel that
// also matches the assistant selector, and a silent rate-limit alert
// after 12 dispatches. None may degrade into silent zero dispatch:
// every round either answers or fails with a named code, and later
// rounds keep dispatching. Distinct surplus assistant elements are
// ambiguous fail-closed (never thinking+final guessing: the second
// of two provider errors must not become the answer), so the
// thinking-match Luna fails named while the other models answer.
test("duck production pushback: busy-stuck Luna answers, thinking-match Luna fails ambiguous", async () => {
  for (const duckPushback of ["busy-stuck-luna", "thinking-match"]) {
    const { context, submissions } = await fixture({ duckProduction: true, lunaMs: 200, otherMs: 200, duckPushback })
    const runtime = new BrowserRuntime("duckai", { timeoutMs: 60_000 })
    runtime.context = async () => context
    const profile = newProfileId()
    try {
      const listed = await runtime.models(profile)
      const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
      for (let round = 1; round <= (duckPushback === "thinking-match" ? 1 : 2); round++) {
        const before = submissions.length
        const out = new Array(DUCK_MODELS.length)
        let next = 0
        const worker = async () => {
          while (next < DUCK_MODELS.length) {
            const i = next++
            try {
              out[i] = (await runtime.chatTurn(profile,
                { model: byName[DUCK_MODELS[i].name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
                AbortSignal.timeout(60_000))).text
            } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
          }
        }
        await Promise.all([worker(), worker(), worker(), worker()])
        console.log(`duck pushback ${duckPushback} round ${round}: dispatched=${submissions.length - before} out=${out.join(",")}`)
        assert.deepEqual(out, DUCK_MODELS.map((model, index) =>
          duckPushback === "thinking-match" && index === 0 ? "BROWSER_AMBIGUOUS_RESPONSE" : "OK"),
          `${duckPushback} round ${round} outcomes`)
        assert.equal(submissions.length - before, 6, `${duckPushback} round ${round} dispatched`)
      }
    } finally { await runtime.dispose().catch(() => {}); await context.close() }
  }
})
test("duck production pushback: rate-limit after round 2 names SITE_ERROR, rounds keep dispatching", async () => {
  const { context, submissions } = await fixture({ duckProduction: true, lunaMs: 150, otherMs: 150, duckPushback: "rate-limit" })
  const runtime = new BrowserRuntime("duckai", { timeoutMs: 60_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 8; round++) {
      const before = submissions.length
      const out = new Array(DUCK_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < DUCK_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[DUCK_MODELS[i].name], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(60_000))).text
          } catch (error) {
            out[i] = `${String(error?.message || error).split(":")[0]}@${error?.browserStage || "-"}`
          }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      const dispatched = submissions.length - before
      console.log(`duck rate-limit round ${round}: dispatched=${dispatched} out=${out.join(",")} uncertain=${runtime.pool(profile).uncertain.size}`)
      assert.equal(dispatched, 6, `round ${round} every probe dispatched, never silent zero`)
      if (round <= 2) assert.deepEqual(out, DUCK_MODELS.map(() => "OK"), `round ${round} all answer`)
      else assert.ok(out.every((entry) => entry.startsWith("BROWSER_SITE_ERROR")),
        `round ${round} every failure named SITE_ERROR: ${out}`)
    }
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})
// Sniffer proof (owner request 2026-12-16): when send resolution
// fails, the structural snapshot names the buttons actually present
// near the composer, carries no prompt text, and compacts into the
// banner form. Broken label "Launch" models the next stale map;
// H61-9: unknown labels are private page text and read null, only
// the closed UI-control vocabulary ("Tools") is named.
test("sniffer snapshot names found buttons, sanitized, banner-compact", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 300 })
  try {
    await page.evaluate(() => document.getElementById("send").setAttribute("aria-label", "Launch"))
    const error = await sendChat(page, site,
      { ...customSelectors, send: siteById("duckai").selectors.send },
      { prompt: "SECRET-PROMPT-TEXT" }).then(() => null, (caught) => caught)
    assert.match(String(error?.message), /^BROWSER_LAYOUT_CHANGED: send/)
    await attachLayoutDiagnostics(error, page, { ...customSelectors, send: siteById("duckai").selectors.send })
    const labels = error.snifferSnapshot.buttons.map((button) => button.label)
    assert.ok(!labels.includes("Launch"), `snapshot labels: ${labels}`)
    assert.ok(labels.includes(null), `snapshot labels: ${labels}`)
    assert.ok(labels.includes("Tools"), `snapshot labels: ${labels}`)
    assert.equal(error.snifferSnapshot.counts.send, 0)
    assert.equal(error.snifferSnapshot.composer.tag, "textarea")
    assert.ok(!JSON.stringify(error.snifferSnapshot).includes("SECRET-PROMPT-TEXT"))
    assert.match(compactSnifferDetail(error.snifferSnapshot), /^ans=\d+ busy=\d+ err=\d+ btns=[A-Za-z0-9_.\-|]*Tools/)
    assert.ok(!compactSnifferDetail(error.snifferSnapshot).includes("Launch"))
    assert.equal(error.snifferDetail, compactSnifferDetail(error.snifferSnapshot))
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

// Ambiguity fails closed: two equally usable Send buttons near the
// composer must refuse with zero dispatch, never guess a click.
test("two equally usable Send buttons refuse ambiguous, zero dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, conversationLayout: true, duckSendLabel: true, generationMs: 300 })
  try {
    await page.evaluate(() => {
      const clone = document.getElementById("send").cloneNode(true)
      clone.removeAttribute("id"); clone.removeAttribute("hidden")
      document.getElementById("send").after(clone)
    })
    await assert.rejects(sendChat(page, site,
      { ...customSelectors, send: siteById("duckai").selectors.send },
      { prompt: "hi" }), /BROWSER_LAYOUT_CHANGED: send send control is duplicated/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

// Candidate fallbacks: an "Ask"-labelled button (other states/sites)
// and an unlabeled submit control of the composer's own form both
// dispatch; Tools (type=button, non-send label) is never clicked.
test("send candidates: Ask label and unlabeled form submit dispatch, Tools never clicked", async () => {
  const { context, page } = await fixture({ customPicker: true, generationMs: 300 })
  try {
    let variantBody = ""
    await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: variantBody }))
    for (const variant of ["ask", "form-submit"]) {
      variantBody = `<!doctype html><meta charset="utf-8">
        <button id="new">New Chat</button>
        <form id="composer-form"><textarea id="prompt"></textarea>
        <button id="tools" type="button">Tools</button>
        ${variant === "ask"
          ? '<button id="arrow" type="button" aria-label="Ask"></button>'
          : '<button id="arrow" type="submit"></button>'}
        </form>
        <div id="busy" hidden>Generating</div><div id="error" hidden>Error</div>
        <section id="answers"></section>
        <script>
        window.__toolsClicked = 0; window.__sent = 0;
        document.getElementById('tools').onclick = () => { window.__toolsClicked++; };
        const arrow = document.getElementById('arrow');
        if (arrow.type === 'button') arrow.onclick = () => document.getElementById('composer-form').requestSubmit();
        document.getElementById('composer-form').addEventListener('submit', (e) => {
          e.preventDefault(); window.__sent++;
          document.getElementById('prompt').value = '';
          document.getElementById('busy').hidden = false;
          const a = document.createElement('div'); a.className = 'answer'; a.textContent = 'par';
          document.getElementById('answers').append(a);
          setTimeout(() => { a.textContent = 'OK'; document.getElementById('busy').hidden = true; }, 300);
        });
        </script>`
      await page.goto(site.url)
      const text = await sendChat(page, site,
        { ...customSelectors, send: siteById("duckai").selectors.send },
        { prompt: "hi" })
      assert.equal(text, "OK", variant)
      assert.equal(await page.evaluate(() => window.__sent), 1, variant)
      assert.equal(await page.evaluate(() => window.__toolsClicked), 0, variant)
    }
  } finally { await context.close() }
})
test("narrow home, Send hidden until typing: two 6-model rounds all send", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, narrowSend: true, generationMs: 300 })
})
test("narrow home, duplicated composer off-viewport: two 6-model rounds all send", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, dupComposer: true, generationMs: 300 })
})
test("narrow home, duplicated Send off-viewport: two 6-model rounds all send", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, dupSend: true, generationMs: 300 })
})
test("owner shape: wide first answer, narrow home after refresh: two 6-model rounds all send", async () => {
  await twoModelTestRounds({ customPicker: true, conversationLayout: true, newChatAfterAnswer: "hidden", narrowAfterFirstSend: true, generationMs: 300 })
})

// Owner v0.1.5 screenshot: wide window, sidebar expanded, composer
// FILLED with the probe, model selected, Send visible — but not sent.
// Models are selected one by one, the message is brought into the web
// chat and never dispatched; page refreshes between probes. Scaled
// Magpie shape: 4 parallel probes, identical hi, slow generation
// (8 s here ~ 20 s live), per-probe host timeout (20 s ~ 60 s live),
// duplicated New Chat control (sidebar + off-viewport variant).
// Serial single-tab queueing means later probes abort before dispatch.
test("slow generation burst: two 6-model rounds every probe dispatched within host timeout", async () => {
  const { context, submissions } = await fixture({ customPicker: true, conversationLayout: true, dupNewChat: true, generationMs: 8000 })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 120_000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const started = Date.now()
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(45_000))).text
          } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      console.log(`round ${round}: ${Date.now() - started}ms dispatched=${submissions.length - before} results=${JSON.stringify(out)}`)
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer within host timeout`)
      assert.equal(submissions.length - before, 6, `round ${round} every probe dispatched`)
    }
    assert.deepEqual(submissions.map((entry) => entry.model).sort(), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5])
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Slow streaming with a long chunk pause: partial text grows, holds
// stable for 7 s while the busy marker stays up, then the final text
// lands and busy detaches. Busy-stuck stable-text completion must
// never return the partial; only the full final text is the answer.
test("slow streaming chunk pause: full text returned, never partial", async () => {
  const { context, page } = await fixture({ customPicker: true, generationMs: 300 })
  try {
    await context.route("**/*", (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><meta charset="utf-8">
        <button id="new">New Chat</button>
        <textarea id="prompt"></textarea>
        <button id="send" type="button" aria-label="Send">Send</button>
        <div id="busy" hidden>Generating</div><div id="error" hidden>Error</div>
        <section id="answers"></section>
        <script>
        window.__sent = 0;
        document.getElementById('send').onclick = () => {
          window.__sent++;
          document.getElementById('prompt').value = '';
          document.getElementById('busy').hidden = false;
          const a = document.createElement('div'); a.className = 'answer'; a.textContent = 'par';
          document.getElementById('answers').append(a);
          setTimeout(() => { a.textContent = 'partial answer'; }, 2000);
          setTimeout(() => { a.textContent = 'OK full answer'; document.getElementById('busy').hidden = true; }, 9000);
        };
        </script>`
    }))
    await page.goto(site.url)
    const text = await sendChat(page, site, customSelectors, { prompt: "hi" })
    assert.equal(text, "OK full answer")
    assert.equal(await page.evaluate(() => window.__sent), 1)
  } finally { await context.close() }
})

// Owner v0.1.6: parallel tabs dispatch and models answer, but a CAPTCHA
// appears mid-burst; the owner solves it manually and the plugin does
// not wait — answers are not returned/recorded, and round 2 fails 6/6
// instantly with 409 BROWSER_TURN_UNCERTAIN while the probe tab has
// closed. Scaled shape: challenge on the 2nd dispatch, human solves
// after 8 s (past the 6 s turn-observation bound), generation 300 ms.
test("CAPTCHA mid-burst: pause for human, record answers, round 2 reuses warm tabs", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300,
    challengeOnDispatch: 2, challengeSolveMs: 8000
  })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 20000 })
  runtime.context = async () => context
  const newPage = context.newPage.bind(context)
  let created = 0
  context.newPage = async (...args) => { created++; return newPage(...args) }
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const createdBefore = created
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(30_000))).text
          } catch (error) { out[i] = String(error?.message || error).slice(0, 160) }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      console.log(`captcha round ${round}: dispatched=${submissions.length - before} createdTabs=${created - createdBefore} results=${JSON.stringify(out)}`)
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer`)
      assert.equal(submissions.length - before, 6, `round ${round} every probe dispatched`)
      if (round === 2)
        assert.equal(created - createdBefore, 0, "round 2 reuses warm probe tabs, no new-Chrome churn")
    }
    // Gentle dispatch: consecutive probe dispatches are staggered, and
    // nothing dispatched while the challenge was waiting for the human
    // (2nd dispatch raised it; the next dispatch follows the solve).
    const times = submissions.map((entry) => entry.at)
    for (let i = 1; i < times.length; i++)
      assert.ok(times[i] - times[i - 1] >= 1500, `dispatch ${i} staggered by ${times[i] - times[i - 1]}ms`)
    assert.ok(times[2] - times[1] >= 7000, `no dispatch into active challenge, gap=${times[2] - times[1]}ms`)
  } finally {
    context.newPage = newPage
    await runtime.dispose().catch(() => {})
    await context.close()
  }
})

// Never solved: precise CAPTCHA failure after the bounded human
// window, no dispatch into the active challenge, and the uncertain
// turn is never replayed on the next round without evidence.
test("CAPTCHA never solved: precise failure, gated dispatches, no replay", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300,
    challengeOnDispatch: 2, challengeSolveMs: 0
  })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 20000, captchaWaitMs: 3000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const out = new Array(CUSTOM_MODELS.length)
    let next = 0
    const worker = async () => {
      while (next < CUSTOM_MODELS.length) {
        const i = next++
        try {
          out[i] = (await runtime.chatTurn(profile,
            { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
            AbortSignal.timeout(30_000))).text
        } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    console.log(`captcha never-solved: dispatched=${submissions.length} results=${JSON.stringify(out)}`)
    assert.equal(out.filter((result) => result === "OK").length, 1, "only the pre-challenge probe answers")
    assert.equal(out.filter((result) => result === "BROWSER_CAPTCHA_REQUIRED").length, 5,
      "challenged and gated probes fail precise CAPTCHA, never layout/uncertain")
    assert.equal(submissions.length, 2, "no dispatch into the active challenge")
    // Round 2: the challenged model (2nd dispatch) is uncertain —
    // challenge still up, answer never landed, no evidence either
    // way — refusal stands, no replay. A healthy model is not
    // bricked by that mark; it fails precise CAPTCHA at the gate
    // instead, still with no dispatch into the challenge.
    const challenged = submissions[1].model
    const healthy = CUSTOM_MODELS.findIndex((_, i) => i !== challenged)
    await assert.rejects(runtime.chatTurn(profile,
      { model: byName[CUSTOM_MODELS[challenged]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
      AbortSignal.timeout(30_000)), /BROWSER_TURN_UNCERTAIN/)
    await assert.rejects(runtime.chatTurn(profile,
      { model: byName[CUSTOM_MODELS[healthy]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
      AbortSignal.timeout(30_000)), /BROWSER_CAPTCHA_REQUIRED/)
    assert.equal(submissions.length, 2, "uncertain turn never replayed, no dispatch into challenge")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Owner v0.1.7: message entered in the composer, send never pressed,
// plugin waiting. Prime suspect: Duck.ai's permanent invisible-
// reCAPTCHA badge iframe is Playwright-visible, so structural challenge
// detection false-positives forever and the site-wide dispatch gate
// never releases. A badge is not an interactive challenge: dispatch
// must proceed, two full rounds, every probe actually submitted.
test("permanent reCAPTCHA badge never gates dispatch: two 6-model rounds", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300, badgeAlways: true
  })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 20000, captchaWaitMs: 4000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(30_000))).text
          } catch (error) { out[i] = String(error?.message || error).slice(0, 160) }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      console.log(`badge round ${round}: dispatched=${submissions.length - before} results=${JSON.stringify(out)}`)
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer despite badge`)
      assert.equal(submissions.length - before, 6, `round ${round} every probe dispatched`)
    }
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Send click lands but the site does not submit (composer still holds
// the exact draft, no busy, no answer) and Enter WOULD submit. R1: a
// delivered click is indistinguishable from a slow queued submit, so
// Enter must never follow it. The turn fails uncertain (never
// notDispatched, so the runtime reconciles instead of resending),
// bounded by the evidence window, with zero Enter dispatches.
test("send click no-op never Enter-recovers: uncertain, zero dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, generationMs: 300, sendNoop: true })
  try {
    await freshChat(page, site, customSelectors)
    const started = Date.now()
    const error = await sendChat(page, site, customSelectors, { prompt: "hi", timeoutMs: 20000 })
      .then(() => null, (e) => e)
    assert.match(String(error?.message || ""), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(error?.notDispatched, undefined, "delivered click is never proven not-dispatched")
    assert.ok(Date.now() - started < 12_000, `bounded, took ${Date.now() - started}ms`)
    assert.equal(submissions.length, 0, "Enter was not pressed")
  } finally { await context.close() }
})

// The one Enter path that remains: the click provably never delivered
// (Send disabled at the click instant, Playwright actionability
// timeout) and bounded negative evidence proves not-dispatched —
// exact draft intact, no busy/answer/challenge/error, Send enabled
// again across reads spanning the proof window, trial click clean.
// Enter is then the first delivered submit: exactly one dispatch.
test("proven not-dispatched click recovers once via Enter, exactly one dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, generationMs: 300, sendNoop: true })
  try {
    await freshChat(page, site, customSelectors)
    // Disable Send at the resolved Send locator's first real click
    // instant (not beforeSubmit, whose re-proof now waits for Send to
    // re-enable): the click provably never delivers, then Send
    // re-enables for the bounded not-dispatched proof and Enter.
    const locate = page.locator.bind(page)
    let sendDisabled = false
    page.locator = (selector, ...args) => {
      const raw = locate(selector, ...args)
      if (typeof selector !== "string" || !selector.includes("data-maxrouter-send")) return raw
      return new Proxy(raw, {
        get(target, property) {
          if (property === "click") return async (options) => {
            if (!sendDisabled && !options?.trial) {
              sendDisabled = true
              await page.evaluate(() => {
                const send = document.getElementById("send")
                send.disabled = true
                setTimeout(() => { send.disabled = false }, 5500)
              })
            }
            return target.click(options)
          }
          const value = Reflect.get(target, property, target)
          return typeof value === "function" ? value.bind(target) : value
        }
      })
    }
    const text = await sendChat(page, site, customSelectors, {
      prompt: "hi", timeoutMs: 20_000
    })
    assert.equal(text, "OK")
    assert.equal(submissions.length, 1, "exactly one dispatch via Enter")
  } finally { await context.close() }
})

// R1 exactly-once: the click is accepted but dispatch evidence is
// slow (4.5 s > the old 3 s window) while the composer still holds
// the exact draft. Absence of evidence is not proof of non-dispatch:
// Enter here would submit a second identical turn when the queued
// click lands. Exactly one dispatch, answer recorded.
test("slow dispatch evidence never Enter-recovers: exactly one dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, generationMs: 300, slowDispatchMs: 4500 })
  try {
    await freshChat(page, site, customSelectors)
    const text = await sendChat(page, site, customSelectors, { prompt: "hi", timeoutMs: 20_000 })
    assert.equal(text, "OK")
    assert.equal(submissions.length, 1, "exactly one dispatch despite slow evidence")
  } finally { await context.close() }
})

// Dead send (click delivered, site never submits, Enter would not
// either): bounded BROWSER_TURN_UNCERTAIN, never a silent filled wait,
// a response timeout, or a notDispatched tag the runtime could resend
// on — after a delivered click, non-dispatch cannot be proven.
test("dead send fails bounded BROWSER_TURN_UNCERTAIN, never notDispatched", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true, generationMs: 300, sendDead: true })
  try {
    await freshChat(page, site, customSelectors)
    const started = Date.now()
    const error = await sendChat(page, site, customSelectors, { prompt: "hi", timeoutMs: 20000 })
      .then(() => null, (e) => e)
    assert.match(String(error?.message || ""), /BROWSER_TURN_UNCERTAIN/)
    assert.equal(error?.notDispatched, undefined)
    assert.ok(Date.now() - started < 12_000, `bounded, took ${Date.now() - started}ms`)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

// Stale gate: the human solves the challenge AFTER the plugin's bound
// expired and the owning probe already failed. Nobody calls
// noteChallenge(false); the gate must re-validate and release, or
// every later probe fills and waits/errors at beforeSubmit forever.
test("challenge solved after bound expiry releases the dispatch gate", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300,
    challengeOnDispatch: 2, challengeSolveMs: 7000
  })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 20000, captchaWaitMs: 3000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const runRound = async () => {
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(90_000))).text
          } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      return out
    }
    const round1 = await runRound()
    console.log(`stale-gate round1: dispatched=${submissions.length} results=${JSON.stringify(round1)}`)
    // Human solves at 7 s; wait past it, then round 2 must dispatch.
    await new Promise((resolve) => setTimeout(resolve, 5000))
    const before = submissions.length
    const round2 = await runRound()
    console.log(`stale-gate round2: dispatched=${submissions.length - before} results=${JSON.stringify(round2)}`)
    assert.equal(round2.filter((result) => result === "BROWSER_CAPTCHA_REQUIRED").length, 0,
      "gate released after late solve, no filled-and-waiting probes")
    assert.ok(submissions.length - before >= 5, "round 2 probes actually dispatched")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Owner v0.1.7 clarified shape, NO visible CAPTCHA at all: round 1
// requests reached 2 models; round 2 no request reached the site,
// message entered in the composer but send never pressed. Mechanism:
// invisible-reCAPTCHA badge renders after the 2nd dispatch; structural
// detection counted it as a challenge, the site-wide gate noted it and
// never released (owning probe died at its bound, nobody cleared the
// note), so round-2 probes filled then waited/errored at beforeSubmit
// with zero dispatch. Green: badge is not a challenge, gate state
// re-validates, both rounds dispatch every probe.
test("no-CAPTCHA badge after 2 dispatches: round 2 still dispatches every probe", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300, badgeOnDispatch: 3
  })
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 20000, captchaWaitMs: 4000 })
  runtime.context = async () => context
  const profile = newProfileId()
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    for (let round = 1; round <= 2; round++) {
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(30_000))).text
          } catch (error) { out[i] = String(error?.message || error).slice(0, 160) }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      console.log(`badge-on-dispatch round ${round}: dispatched=${submissions.length - before} results=${JSON.stringify(out)}`)
      assert.deepEqual(out, CUSTOM_MODELS.map(() => "OK"), `round ${round} all answer, no visible CAPTCHA`)
      assert.equal(submissions.length - before, 6, `round ${round} every probe dispatched`)
    }
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// Gate chain robustness: a user-cancelled waiter and a CAPTCHA-bound
// expiry inside the dispatch-gate chain must not poison later probes;
// once the challenge note clears, the next gate turn dispatches.
test("aborted and expired gate waiters do not poison the dispatch chain", async () => {
  const runtime = new BrowserRuntime("duckai", { selectors: customSelectors, captchaWaitMs: 1500 })
  const profile = newProfileId()
  const challenged = { isClosed: () => false, evaluate: async () => true }
  try {
    runtime.noteChallenge(profile, true, challenged)
    const cancel = new AbortController()
    const first = runtime.probeDispatchGate(profile, cancel.signal)
    setTimeout(() => cancel.abort(), 200)
    await assert.rejects(first, (error) => error?.name === "AbortError")
    await assert.rejects(runtime.probeDispatchGate(profile, undefined), /BROWSER_CAPTCHA_REQUIRED/)
    runtime.noteChallenge(profile, false, challenged)
    await runtime.probeDispatchGate(profile, undefined)
  } finally { await runtime.dispose().catch(() => {}) }
})

// Owner v0.1.8: round 1 requests reached the models, round 2 (second
// Test models press) no request reached / no answers. Partial round 1
// is the recurring shape: one model generates past the observation
// bound and its turn is left uncertain; the identical "hi" fingerprint
// is shared by every probe, so that one uncertain mark must not brick
// the other five models in round 2. Uncertain state is scoped to the
// model that actually dispatched; the slow model itself is never
// replayed without evidence, and once its answer lands a later round
// records/serves it. Host re-instantiation between rounds included.
test("partial round 1 (one uncertain model): round 2 dispatches every other model", async () => {
  const { context, submissions } = await fixture({
    customPicker: true, conversationLayout: true, generationMs: 300,
    slowModelIndex: 5, slowGenerationMs: 90_000
  })
  const profile = newProfileId()
  // Healthy budget must cover prep + dispatch stagger + 5 s completion
  // stability under parallel-tab CPU contention; the slow model (90 s)
  // still exceeds it, so round 1 leaves it uncertain as asserted.
  let runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 30_000 })
  runtime.context = async () => context
  try {
    const listed = await runtime.models(profile)
    const byName = Object.fromEntries([...listed.values()].map((model) => [model.name, model.id]))
    const runRound = async () => {
      const before = submissions.length
      const out = new Array(CUSTOM_MODELS.length)
      let next = 0
      const worker = async () => {
        while (next < CUSTOM_MODELS.length) {
          const i = next++
          try {
            out[i] = (await runtime.chatTurn(profile,
              { model: byName[CUSTOM_MODELS[i]], max_tokens: 16, stream: true, messages: [{ role: "user", content: "hi" }] },
              AbortSignal.timeout(90_000))).text
          } catch (error) { out[i] = String(error?.message || error).split(":")[0] }
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      return { out, dispatched: submissions.length - before,
        perModel: CUSTOM_MODELS.map((_, i) => submissions.slice(before).filter((e) => e.model === i).length) }
    }
    const round1 = await runRound()
    console.log(`partial round1: dispatched=${round1.dispatched} perModel=${round1.perModel} results=${JSON.stringify(round1.out)}`)
    assert.equal(round1.dispatched, 6, "round 1 every probe dispatched")
    assert.deepEqual(round1.out.slice(0, 5), ["OK", "OK", "OK", "OK", "OK"])
    assert.notEqual(round1.out[5], "OK", "slow model past observation bound is not a false OK")
    // Host re-instantiates the plugin between rounds.
    runtime = new BrowserRuntime("duckai", { selectors: customSelectors, timeoutMs: 30_000 })
    runtime.context = async () => context
    const round2 = await runRound()
    console.log(`partial round2: dispatched=${round2.dispatched} perModel=${round2.perModel} results=${JSON.stringify(round2.out)}`)
    assert.deepEqual(round2.out.slice(0, 5), ["OK", "OK", "OK", "OK", "OK"],
      "one model's uncertain turn must not brick the other models in round 2")
    assert.deepEqual(round2.perModel, [1, 1, 1, 1, 1, 0],
      "round 2 dispatches each healthy model once; uncertain slow model is not replayed")
    // Either refusal stands (answer not landed yet) or reconciliation
    // already recorded/served the landed answer — timing decides
    // which; both are correct and neither replays (perModel above).
    assert.ok(["BROWSER_TURN_UNCERTAIN", "OK"].includes(round2.out[5]),
      `slow model refused or served from landed answer, got ${round2.out[5]}`)
    // The slow answer lands; a later round records/serves it instead
    // of refusing forever, and healthy models dispatch again. Anchor
    // the wait to the slow dispatch itself (recorded submission
    // time + its 90 s generation + margin): a fixed sleep races the
    // round durations, which shrink on a fast runner and stretch on
    // a loaded one, so round 3 could reconcile before the answer
    // landed or waste a minute after it did.
    const slowDispatch = submissions.find((entry) => entry.model === 5)
    const landedBy = slowDispatch.at + 90_000 + 5_000
    const waitMs = landedBy - Date.now()
    console.log(`partial wait: slow dispatched ${Date.now() - slowDispatch.at}ms ago, waiting ${Math.max(0, waitMs)}ms for it to land`)
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
    const round3 = await runRound()
    console.log(`partial round3: dispatched=${round3.dispatched} perModel=${round3.perModel} results=${JSON.stringify(round3.out)}`)
    assert.deepEqual(round3.out, CUSTOM_MODELS.map(() => "OK"), "round 3 all answer after the slow answer lands")
    assert.equal(round3.perModel[5], 0, "landed slow answer is recorded/served, not replayed")
  } finally { await runtime.dispose().catch(() => {}); await context.close() }
})

// ---- Duck/Gemma lane-2 gaps (2026-12-20 review) ----
// Local fixture DOM only; no live website traffic.

test("lane2: beforeSubmit wait re-proves composer contents before dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true })
  try {
    await assert.rejects(sendChat(page, site, customSelectors, {
      prompt: "hello", timeoutMs: 20000,
      beforeSubmit: async () => {
        await page.evaluate(() => { document.getElementById("prompt").value = "tampered" })
      }
    }), /BROWSER_COMPOSER_MISMATCH/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("lane2: beforeSubmit wait re-proves Send enabled before dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true })
  try {
    await assert.rejects(sendChat(page, site, customSelectors, {
      prompt: "hello", timeoutMs: 20000,
      beforeSubmit: async () => {
        await page.evaluate(() => { document.getElementById("send").disabled = true })
      }
    }), /BROWSER_SEND_DISABLED/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("lane2: beforeSubmit wait re-proves the selected model before dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true })
  try {
    const models = await discoverModels(page, site, customSelectors)
    const modelA = [...models.values()][0]
    await assert.rejects(sendChat(page, site, customSelectors, {
      prompt: "hello", timeoutMs: 20000, expectedModel: modelA,
      beforeSubmit: async () => {
        // A reactive reset / manual switch during the stagger wait.
        await page.evaluate(() => {
          document.getElementById("trigger").textContent = "Model B"
          const rows = [...document.querySelectorAll('[role="menuitemradio"]')]
          rows.forEach((row, i) => row.setAttribute("aria-checked", String(i === 1)))
        })
      }
    }), /BROWSER_CONVERSATION_CONFLICT|BROWSER_MODEL_UNAVAILABLE/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("lane2: beforeSubmit wait re-proves the site before dispatch", async () => {
  const { context, page, submissions } = await fixture({ customPicker: true })
  try {
    await assert.rejects(sendChat(page, site, customSelectors, {
      prompt: "hello", timeoutMs: 20000,
      beforeSubmit: async () => { await page.goto("about:blank") }
    }), /BROWSER_LOGIN_REQUIRED/)
    assert.equal(submissions.length, 0)
  } finally { await context.close() }
})

test("lane2: usableVisible lone candidate still needs usability proof", async () => {
  const { context, page } = await fixture()
  try {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend",
        '<button id="lone-disabled" disabled>Disabled</button>' +
        '<button id="lone-aria-disabled" aria-disabled="true">Aria disabled</button>' +
        '<textarea id="lone-readonly" readonly></textarea>' +
        '<div inert><button id="lone-inert">Inert</button></div>' +
        '<button id="lone-ok">OK</button>')
    })
    await assert.rejects(usableVisible(page, "#lone-disabled", { settleMs: 300 }), /BROWSER_LAYOUT_CHANGED/)
    await assert.rejects(usableVisible(page, "#lone-aria-disabled", { settleMs: 300 }), /BROWSER_LAYOUT_CHANGED/)
    await assert.rejects(usableVisible(page, "#lone-readonly", { settleMs: 300, editable: true }), /BROWSER_LAYOUT_CHANGED/)
    await assert.rejects(usableVisible(page, "#lone-inert", { settleMs: 300 }), /BROWSER_LAYOUT_CHANGED/)
    const ok = await usableVisible(page, "#lone-ok", { settleMs: 300 })
    assert.equal(await ok.innerText(), "OK")
  } finally { await context.close() }
})

async function gemmaLaneFixture(setup) {
  const gemma = siteById("gemma")
  const { context, page, submissions } = await fixture({}, gemma)
  await page.evaluate(setup)
  return { gemma, context, page, submissions }
}

test("lane2: openModelPicker does not trust a foreign menu's options as models", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-label="Send message">Send</button>' +
      '<button id="trigger" aria-haspopup="menu" aria-expanded="false">Model A</button>' +
      '<div id="foreign"><button role="menuitem">Profile</button>' +
      '<button role="menuitem">Settings</button></div>' +
      '<div id="menu" hidden><button role="menuitem">Model A</button>' +
      '<button role="menuitem">Model B</button></div>'
    const trigger = document.getElementById("trigger")
    trigger.onclick = () => {
      // Outside-click closes the foreign menu; the picker opens.
      document.getElementById("foreign").hidden = true
      const menu = document.getElementById("menu")
      menu.hidden = !menu.hidden
      trigger.setAttribute("aria-expanded", String(!menu.hidden))
    }
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return
      document.getElementById("menu").hidden = true
      document.getElementById("foreign").hidden = true
      trigger.setAttribute("aria-expanded", "false")
    })
  })
  try {
    const models = await discoverUIModels(page, gemma, gemma.selectors)
    assert.deepEqual([...models.values()].map((m) => m.name), ["Model A", "Model B"])
    assert.equal(await page.locator("#menu").isVisible(), false)
  } finally { await context.close() }
})

test("lane2: picker options that stay mixed with a foreign menu fail closed, foreign menu untouched", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-label="Send message">Send</button>' +
      '<button id="trigger" aria-haspopup="menu" aria-expanded="false">Model A</button>' +
      '<div id="foreign"><button role="menuitem">Profile</button></div>' +
      '<div id="menu" hidden><button role="menuitem">Model A</button></div>'
    const trigger = document.getElementById("trigger")
    trigger.onclick = () => {
      document.getElementById("menu").hidden = false
      trigger.setAttribute("aria-expanded", "true")
    }
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return
      document.getElementById("menu").hidden = true
      document.getElementById("foreign").hidden = true
      trigger.setAttribute("aria-expanded", "false")
    })
  })
  try {
    await assert.rejects(discoverUIModels(page, gemma, gemma.selectors), /BROWSER_LAYOUT_CHANGED/)
    assert.equal(await page.locator("#foreign").isVisible(), true,
      "cleanup Escape must not dismiss the unowned foreign menu")
  } finally { await context.close() }
})

test("lane2: dismissModelPicker never Escapes an unowned foreign menu", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-label="Send message">Send</button>' +
      '<button id="trigger" aria-haspopup="menu" aria-expanded="false">Model A</button>' +
      '<div id="foreign"><button role="menuitem">Profile</button></div>' +
      '<div id="menu" hidden><button role="menuitem">Model A</button></div>'
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") document.getElementById("foreign").hidden = true
    })
  })
  try {
    // Trigger label already matches: the fast path must not Escape the
    // foreign menu that happens to share the generic menuitem role.
    await selectModel(page, gemma.selectors, { value: "Model A", name: "Model A", fullName: "Model A" })
    assert.equal(await page.locator("#foreign").isVisible(), true)
  } finally { await context.close() }
})

test("lane2: exactModelOption badge stripping matches discovery for Pro/Upgrade model names", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-label="Send message">Send</button>' +
      '<button id="trigger" aria-haspopup="menu" aria-expanded="false">Other</button>' +
      '<div id="menu" hidden>' +
      '<button role="menuitem">Other</button>' +
      '<button role="menuitem"><div>Pro Max</div><div>Fast coding</div></button>' +
      '<button role="menuitem"><div>Upgrade Preview</div><div>Sneak peek</div></button>' +
      '</div>'
    const trigger = document.getElementById("trigger"), menu = document.getElementById("menu")
    trigger.onclick = () => {
      menu.hidden = !menu.hidden
      trigger.setAttribute("aria-expanded", String(!menu.hidden))
    }
    menu.querySelectorAll('[role="menuitem"]').forEach((item) => {
      item.onclick = () => {
        trigger.textContent = item.innerText.split("\n")[0]
        menu.hidden = true
        trigger.setAttribute("aria-expanded", "false")
      }
    })
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { menu.hidden = true; trigger.setAttribute("aria-expanded", "false") }
    })
  })
  try {
    const models = await discoverUIModels(page, gemma, gemma.selectors)
    assert.deepEqual([...models.values()].map((m) => m.name),
      ["Other", "Pro Max", "Upgrade Preview"])
    const proMax = [...models.values()].find((m) => m.name === "Pro Max")
    await selectModel(page, gemma.selectors, proMax)
    assert.equal((await page.locator("#trigger").innerText()).trim(), "Pro Max")
    const preview = [...models.values()].find((m) => m.name === "Upgrade Preview")
    await selectModel(page, gemma.selectors, preview)
    assert.equal((await page.locator("#trigger").innerText()).trim(), "Upgrade Preview")
  } finally { await context.close() }
})

test("lane2: hasActiveGeneration ignores inert and aria-hidden ancestors", async () => {
  const { context, page } = await fixture()
  try {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend",
        '<div inert><button class="stop-inert">Stop</button></div>' +
        '<div aria-hidden="true"><button class="stop-hidden">Stop</button></div>' +
        '<button class="stop-live">Stop</button>')
    })
    assert.equal(await hasActiveGeneration(page, ".stop-inert"), false)
    assert.equal(await hasActiveGeneration(page, ".stop-hidden"), false)
    assert.equal(await hasActiveGeneration(page, ".stop-live"), true)
  } finally { await context.close() }
})

test("lane2: freshChat alt New Chat never clicks a chat-history title", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    localStorage.removeItem("historyClicked")
    document.body.innerHTML =
      '<aside><button aria-label="Start a new chat from the sidebar" hidden>New chat</button>' +
      '<ul><li><button id="history">New Chat ideas</button></li></ul></aside>' +
      '<main><section id="answers"></section>' +
      '<textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-haspopup="menu" aria-expanded="false">Model A</button>' +
      '<button aria-label="Send message">Send</button>' +
      '<button aria-label="Stop generating" hidden>Stop</button></main>'
    document.getElementById("history").onclick = () => {
      localStorage.setItem("historyClicked", "1")
      const answer = document.createElement("div")
      answer.className = "chat-markdown bg-transparent text-foreground"
      answer.textContent = "old answer"
      document.getElementById("answers").append(answer)
    }
  })
  try {
    // No usable alt control: home navigation fallback, history untouched.
    await freshChat(page, gemma, gemma.selectors, { settleTimeoutMs: 1500 })
    assert.equal(await page.evaluate(() => localStorage.getItem("historyClicked")), null)
  } finally { await context.close() }
})

// ---- Gemma lane-2 hardening (2026-12-20) ---------------------------------
// Quota detector: the Continue-with-Google control's aria-label and
// visible text need not agree (icon buttons carry a different
// aria-label; labelled buttons may show short text), and a decoy
// visible textarea earlier in the DOM must not shadow the real
// composer the banner sits above.
test("gemma2: quota gate survives aria-label/text mismatch and a decoy first textarea", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<div style="position:fixed;top:0;left:0"><textarea aria-label="Search chats" style="width:200px;height:40px"></textarea></div>' +
      '<main style="margin-top:320px">' +
      '<div id="banner" style="width:560px">Guest quota exceeded. Please sign in to continue.' +
      '<button aria-label="Sign in with Google">Continue with Google</button></div>' +
      '<div id="composer"><textarea aria-label="Ask Gemma AI" style="width:500px;height:60px"></textarea>' +
      '<button aria-label="Send message" disabled>Send</button></div></main>'
  })
  try {
    assert.equal(await hasGemmaGuestQuotaGate(page, gemma, gemma.selectors), true)
    // Variant: exact phrase only in the aria-label, short visible text.
    await page.evaluate(() => {
      const button = document.querySelector("#banner button")
      button.setAttribute("aria-label", "Continue with Google to sign in")
      button.textContent = "Continue"
    })
    assert.equal(await hasGemmaGuestQuotaGate(page, gemma, gemma.selectors), true)
    // Quoted phrase inside a long chat message beside a Google button
    // in the sign-in dialog shape still never counts.
    await page.evaluate(() => {
      document.body.innerHTML =
        '<main><div class="chat-markdown bg-transparent text-foreground">' +
        "Guest quota exceeded. Please sign in to continue. ".repeat(12) + "</div>" +
        '<div id="composer"><textarea aria-label="Ask Gemma AI" style="width:500px;height:60px"></textarea>' +
        '<button aria-label="Send message" disabled>Send</button></div></main>'
    })
    assert.equal(await hasGemmaGuestQuotaGate(page, gemma, gemma.selectors), false)
  } finally { await context.close() }
})

test("gemma2: signed-in quota/limit banner above composer is a terminal gate, not guest", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<main style="margin-top:320px">' +
      '<div id="banner" style="width:560px">Daily usage limit reached. Upgrade to continue chatting.' +
      '<button>Upgrade</button></div>' +
      '<div id="composer"><textarea aria-label="Ask Gemma AI" style="width:500px;height:60px"></textarea>' +
      '<button aria-label="Send message" disabled>Send</button></div></main>'
  })
  try {
    const gate = await hasGemmaQuotaGate(page, gemma, gemma.selectors)
    assert.equal(gate?.kind, "limit")
    assert.equal(await hasGemmaGuestQuotaGate(page, gemma, gemma.selectors), false)
    // A normal page (no banner) and a promo mentioning limits far from
    // the composer are not gates.
    await page.evaluate(() => {
      document.getElementById("banner").remove()
      document.body.insertAdjacentHTML("afterbegin",
        '<header style="position:fixed;top:0;left:0">Usage limit reached? Upgrade for more.<button>Upgrade</button></header>')
    })
    assert.equal(await hasGemmaQuotaGate(page, gemma, gemma.selectors), null)
  } finally { await context.close() }
})

// Decoy visible textarea NEAR the composer and larger than it (a
// feedback/search panel sharing the composer neighbourhood): area
// dominance must not fill the decoy; the composer sharing a container
// with Send wins, the decoy stays byte-identical, one dispatch.
test("gemma2: larger decoy textarea near composer never receives the prompt", async () => {
  const { gemma, context, page, submissions } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<main style="margin-top:200px">' +
      '<div id="feedback"><textarea id="decoy" aria-label="Feedback" style="width:700px;height:160px"></textarea></div>' +
      '<section id="answers"></section>' +
      '<div id="composer"><textarea id="real" aria-label="Ask Gemma AI" style="width:400px;height:50px"></textarea>' +
      '<button id="send" aria-label="Send message" disabled>Send</button></div>' +
      '<button aria-label="Start a new chat from the sidebar">New chat</button>' +
      '<button aria-haspopup="menu" aria-expanded="false">Model A</button>' +
      '<button aria-label="Stop generating" hidden>Stop</button></main>'
    const ta = document.getElementById("real"), send = document.getElementById("send")
    ta.addEventListener("input", () => { send.disabled = !ta.value.trim() })
    send.onclick = () => {
      if (send.disabled) return
      window.recordSubmit?.({ prompt: ta.value })
      ta.value = ""; send.disabled = true
      const stop = document.querySelector('[aria-label^="Stop"]'); stop.hidden = false
      const answer = document.createElement("div")
      answer.className = "chat-markdown bg-transparent text-foreground"
      answer.textContent = "OK"
      document.getElementById("answers").append(answer)
      setTimeout(() => { stop.hidden = true }, 200)
    }
  })
  try {
    assert.equal(await sendChat(page, gemma, gemma.selectors,
      { prompt: "hi", timeoutMs: 20000 }), "OK")
    assert.deepEqual(submissions.map((s) => s.prompt), ["hi"])
    assert.equal(await page.locator("#decoy").inputValue(), "")
  } finally { await context.close() }
})

// A lone visible textarea far from a visible Send is a decoy (the real
// composer is hidden/not rendered): composer resolution must fail
// closed instead of filling it.
test("gemma2: lone far textarea is not the composer when Send is visible elsewhere", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<div style="position:fixed;top:0;left:0"><textarea aria-label="Search chats" style="width:300px;height:50px"></textarea></div>' +
      '<main style="margin-top:600px"><button aria-label="Send message">Send</button></main>'
  })
  try {
    await assert.rejects(usableVisible(page, gemma.selectors.composer, {
      stage: "composer", settleMs: 400, editable: true,
      nearSelector: gemma.selectors.send, requireNear: true
    }), /BROWSER_LAYOUT_CHANGED/)
  } finally { await context.close() }
})

// Reconciliation must not read a decoy textarea's draft as the
// composer's (or its emptiness as proof the composer cleared).
test("gemma2: inspectTurnState does not read a decoy textarea as the composer", async () => {
  const { gemma, context, page } = await gemmaLaneFixture(() => {
    document.body.innerHTML =
      '<div><textarea aria-label="Search chats">decoy draft</textarea></div>' +
      '<main><section><div class="chat-markdown bg-transparent text-foreground">prior</div></section>' +
      '<div id="composer"><textarea aria-label="Ask Gemma AI"></textarea>' +
      '<button aria-label="Send message" disabled>Send</button></div></main>'
  })
  try {
    const turn = await inspectTurnState(page, gemma.selectors, gemma)
    assert.equal(turn.answers, 1)
    assert.notEqual(turn.composerValue, "decoy draft")
  } finally { await context.close() }
})
