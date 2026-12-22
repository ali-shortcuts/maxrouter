// MaxRouter existing-browser background worker.
//
// Native commands (from the local MaxRouter host):
//   { type: "ping", requestId }
//   { type: "open-site" | "site-state", requestId, siteId }
//   { type: "discover-models" | "chat-turn", requestId, siteId,
//     model: { label, value }, prompt, timeoutMs }
//
// discover-models / chat-turn are forwarded as one bounded
// { type: "maxrouter-op", op, siteId, model, prompt, timeoutMs }
// message to one existing tab for the site in the already-open
// Chrome/Edge (focused first); a tab is created only when none exists
// for that site, in the existing browser window. No second browser or
// window is ever opened, and no cookie/storage is accessed. Ops and
// open-site for the same site share one serialized queue so two
// turns never interleave in one tab and concurrent opens never
// create duplicate tabs; a repeated in-flight requestId never
// dispatches twice, and an op that waited in the queue past its
// deadline is dropped before dispatch, never sent late.
const SITES = {
  duckai: { origin: "https://duck.ai", url: "https://duck.ai/" },
  g4f: { origin: "https://g4f.dev", url: "https://g4f.dev/chat/" },
  askai: { origin: "https://askai.free", url: "https://askai.free/" },
  "t3-chat": { origin: "https://t3.chat", url: "https://t3.chat/" },
  gemma: { origin: "https://gemmaai.online", url: "https://gemmaai.online/chat" },
  infinall: { origin: "https://app.infinall.ai", url: "https://app.infinall.ai/" },
  arena: { origin: "https://arena.ai", url: "https://arena.ai/" },
  deepseek: { origin: "https://chat.deepseek.com", url: "https://chat.deepseek.com/" }
};
// Only these four sites have a reviewed discover/chat mapping in the
// content script; the rest fail closed until mapped.
const OP_SITES = new Set(["duckai", "gemma", "arena", "deepseek"]);
const MAX_PROMPT_CHARS = 120000;
const MAX_TEXT_CHARS = 200000;
const MAX_MODELS = 500;
let port = null;
function connect() {
  if (port) return port;
  port = chrome.runtime.connectNative("com.maxrouter.browser");
  port.onDisconnect.addListener(() => { port = null; });
  port.onMessage.addListener((message) => { void handle(message); });
  return port;
}
function reply(value) { try { connect().postMessage(value); } catch {} }
// Exact interstitial title shapes only: a user conversation
// titled "Security verification help" is not a challenge page.
const INTERSTITIAL_TITLE = /^(just a moment|attention required|checking your browser|security verification)([.!\u2026]+)?(\s*[|\u00b7-]\s*cloudflare)?$/i;
const tabOnSite = (tab, siteId) => {
  const url = typeof tab?.url === "string" ? tab.url : "";
  const origin = SITES[siteId].origin;
  return url === origin || url.startsWith(origin + "/")
    || url.startsWith(origin + "?") || url.startsWith(origin + "#");
};
async function tabState(tab, siteId) {
  // Pinned tab off-origin (Continue-with-Google redirect): the
  // extension has no host permission there, so URL/title may be
  // unreadable. It is the same tab mid-sign-in, never "not-open"
  // and never a reason to create a duplicate tab.
  if (!tabOnSite(tab, siteId))
    return { tabId: tab.id, windowId: tab.windowId,
      origin: SITES[siteId].origin, state: "login-required",
      session: "browser-managed", guidance: "manual-sign-in" };
  // Interstitial title first: while Cloudflare's check page is up
  // the content script may not run there at all, and observation
  // stays title-only — never poke the challenge page. The human
  // verifies in this same tab; the host polls site-state and
  // resumes automatically once the real site reports ready.
  if (INTERSTITIAL_TITLE.test(String(tab.title || "").trim()))
    return { tabId: tab.id, windowId: tab.windowId,
      origin: SITES[siteId].origin, state: "challenge",
      session: "browser-managed", guidance: "manual-verification" };
  let state = tab.status === "loading" ? "loading" : "unknown";
  let contentExtensionVersion;
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: "maxrouter-state" });
    if (["ready", "challenge", "login-required", "loading", "unknown"].includes(result?.state)) state = result.state;
    // Forward only the closed two-number display-version shape (or
    // "unknown"); a stale content script left in this already-open
    // tab after an extension reload then reports its real version
    // instead of the value being dropped here.
    if (typeof result?.extensionVersion === "string"
      && /^(?:\d+\.\d+|unknown)$/.test(result.extensionVersion))
      contentExtensionVersion = result.extensionVersion;
  } catch {}
  return { tabId: tab.id, windowId: tab.windowId, origin: SITES[siteId].origin, state,
    ...(contentExtensionVersion !== undefined
      ? { contentExtensionVersion } : {}),
    session: "browser-managed",
    guidance: state === "challenge" ? "manual-verification" : state === "login-required" ? "manual-sign-in" : "none" };
}
// One pinned tab per site: the tab an op/open first used is the
// conversation identity. Focus moving to another same-site tab
// must not silently continue the follow-up in a different thread,
// and a login redirect in the pinned tab must not spawn a
// duplicate. The pin clears only when that tab is closed.
const pinnedTabs = new Map();
async function pinnedTab(siteId) {
  const tabId = pinnedTabs.get(siteId);
  if (tabId === undefined) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab) return tab;
  } catch {}
  pinnedTabs.delete(siteId);
  return null;
}
async function findTab(siteId) {
  const pinned = await pinnedTab(siteId);
  if (pinned) return pinned;
  const tabs = await chrome.tabs.query({ url: `${SITES[siteId].origin}/*` });
  if (!tabs.length) return null;
  // Prefer the tab the user is looking at: active tab of the focused
  // window, then any active tab, then most recently used.
  try {
    const focused = await chrome.windows.getLastFocused();
    const inFocused = tabs.find((tab) => tab.active && tab.windowId === focused?.id);
    if (inFocused) { pinnedTabs.set(siteId, inFocused.id); return inFocused; }
  } catch {}
  const found = tabs.find((tab) => tab.active)
    || [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (found) pinnedTabs.set(siteId, found.id);
  return found;
}
async function focusTab(tab) {
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Bounded wait for a (possibly just-created) tab to finish loading so
// the content script is present before the op is forwarded.
async function waitTabLoaded(tabId, timeoutMs) {
  const deadline = Date.now() + Math.min(timeoutMs, 30000);
  for (;;) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); }
    catch { return null; }
    if (tab.status === "complete") return tab;
    if (Date.now() >= deadline) return tab;
    await sleep(250);
  }
}
const clampTimeout = (value, fallback, max) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(Math.round(n), 1000), max);
};
// Identity text is cleaned, never truncated: a label/value over
// the bound stays over it so validation refuses it instead of
// minting a truncated identity another model can share.
const cleanShort = (value) => typeof value === "string"
  ? value.replace(/\s+/g, " ").trim() : "";
function validateOp(message) {
  const op = message.type;
  if (!OP_SITES.has(message.siteId)) return null;
  const model = {
    label: cleanShort(message.model?.label),
    value: cleanShort(message.model?.value)
  };
  if (model.label.length > 200 || model.value.length > 200) return null;
  if (op === "discover-models") {
    return { op, siteId: message.siteId, model,
      timeoutMs: clampTimeout(message.timeoutMs, 30000, 120000) };
  }
  const prompt = typeof message.prompt === "string" ? message.prompt : "";
  if ((!model.label && !model.value) || !prompt.trim()
    || prompt.length > MAX_PROMPT_CHARS) return null;
  return { op, siteId: message.siteId, model, prompt,
    timeoutMs: clampTimeout(message.timeoutMs, 180000, 300000) };
}
function validateOpResult(result, op) {
  const dispatched = op === "chat-turn";
  if (!result || typeof result !== "object" || Array.isArray(result))
    return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched };
  if (result.ok === true && op === "discover-models") {
    if (!Array.isArray(result.models) || !result.models.length
      || result.models.length > MAX_MODELS)
      return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched: false };
    const models = result.models.map((model) => ({
      label: cleanShort(model?.label), value: cleanShort(model?.value)
    }));
    if (models.some((model) => !model.label || !model.value
      || model.label.length > 200 || model.value.length > 200))
      return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched: false };
    return { ok: true, models };
  }
  if (result.ok === true && op === "chat-turn") {
    if (typeof result.text !== "string" || !result.text.trim()
      || result.text.length > MAX_TEXT_CHARS
      || result.dispatched !== true)
      return { ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true };
    return { ok: true, text: result.text, dispatched: true };
  }
  if (result.ok === false
    && /^BROWSER_[A-Z][A-Z0-9_]{2,63}$/.test(result.error || "")
    && typeof result.dispatched === "boolean")
    return { ok: false, error: result.error, dispatched: result.dispatched };
  return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched };
}
async function runOp(command) {
  // The deadline starts when the op is queued, not when it reaches
  // the head of the per-site queue: an op that waited past its
  // deadline (the host has already given up on it) is dropped
  // before dispatch, never sent late into the tab.
  const remainingMs = () => command.deadlineAt - Date.now();
  const dropped = () => ({ ok: false,
    error: "BROWSER_UI_TIMEOUT", dispatched: false });
  if (remainingMs() < 1000) return dropped();
  let tab;
  try {
    tab = await findTab(command.siteId);
    if (!tab) {
      // Create only when absent, in the existing browser window.
      tab = await chrome.tabs.create(
        { url: SITES[command.siteId].url, active: true });
      pinnedTabs.set(command.siteId, tab.id);
    }
    if (!tabOnSite(tab, command.siteId)) {
      // Pinned tab is mid-sign-in off-origin: proven not dispatched,
      // so the host waits in that same tab and resumes exactly once.
      await focusTab(tab).catch(() => {});
      return { ok: false, error: "BROWSER_LOGIN_REQUIRED",
        dispatched: false };
    }
    await focusTab(tab);
    if (remainingMs() < 1000) return dropped();
    tab = await waitTabLoaded(tab.id, remainingMs());
  } catch {
    // Tab lookup/creation/focus failed before the op message was
    // sent: proven not dispatched. Reporting it as unknown made
    // the host quarantine a turn that never reached the tab.
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false };
  }
  if (!tab)
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE", dispatched: false };
  if (remainingMs() < 1000) return dropped();
  const message = { type: "maxrouter-op", op: command.op,
    siteId: command.siteId, model: command.model,
    prompt: command.prompt,
    timeoutMs: remainingMs() };
  // The content script bounds itself by timeoutMs; the grace period
  // only covers message delivery. A chat that outlives both is
  // uncertain and must never be resent.
  let timer = null;
  // The reply may time out while the content op is still running
  // in the tab; `settled` lets the per-site queue hold until the
  // tab op actually finishes (bounded), so the next turn never
  // interleaves with a dispatch still in flight.
  const opPromise = chrome.tabs.sendMessage(tab.id, message);
  const settled = Promise.race([
    opPromise.then(() => {}, () => {}),
    sleep(command.timeoutMs + 60000)
  ]);
  try {
    const result = await Promise.race([
      opPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("op-timeout")),
          remainingMs() + 4000);
      })
    ]);
    return { result: validateOpResult(result, command.op), settled };
  } catch (error) {
    if (error?.message === "op-timeout") {
      return { result: command.op === "chat-turn"
        ? { ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true }
        : { ok: false, error: "BROWSER_UI_TIMEOUT", dispatched: false },
        settled };
    }
    // A closed message port mid-chat may mean the tab navigated after
    // dispatch: uncertain, never resent. No receiver at all (tab
    // predates the extension) means nothing was dispatched.
    if (command.op === "chat-turn"
      && /message port closed/i.test(error?.message || ""))
      return { result: { ok: false,
        error: "BROWSER_TURN_UNCERTAIN", dispatched: true }, settled };
    return { result: { ok: false,
      error: "BROWSER_TAB_UNAVAILABLE", dispatched: false }, settled };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// Serialize per site: ops and open-site share one queue per site so
// two turns never interleave in one tab and concurrent open-site
// calls (or an open racing an op's tab creation) can never create
// duplicate tabs for the same site. A repeated in-flight requestId
// joins the same run instead of dispatching a second turn.
const siteQueues = new Map();
const inFlight = new Map();
function enqueueSite(siteId, operation) {
  const previous = siteQueues.get(siteId) || Promise.resolve();
  const run = previous.then(operation, operation);
  // Queue tail waits for tab-op settlement, not just the reply:
  // an op-timeout reply must not release the next turn into a tab
  // whose previous dispatch is still running.
  const settled = run.then(
    (value) => value?.settled ?? value, () => {}).then(() => {}, () => {});
  siteQueues.set(siteId, settled);
  const result = run.then((value) =>
    value && typeof value === "object" && "result" in value
      ? value.result : value);
  return { result, settled };
}
function enqueueOp(requestId, command) {
  if (inFlight.has(requestId)) return inFlight.get(requestId);
  command.deadlineAt = Date.now() + command.timeoutMs;
  const { result, settled } = enqueueSite(command.siteId,
    () => runOp(command));
  inFlight.set(requestId, result);
  // The dedupe entry lives until the tab op settles, not until the
  // reply: after an op-timeout (uncertain) reply the dispatch may
  // still be running in the tab, and a repeated requestId in that
  // window previously queued a second dispatch behind settlement.
  settled.then(() => {
    if (inFlight.get(requestId) === result) inFlight.delete(requestId);
  });
  return result;
}
async function openSite(siteId, site) {
  let tab = await findTab(siteId);
  let created = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: site.url, active: true });
    pinnedTabs.set(siteId, tab.id);
    created = true;
  }
  await focusTab(tab);
  return { ok: true, siteId, created, ...(await tabState(tab, siteId)) };
}
async function handle(message) {
  const requestId = typeof message?.requestId === "string" ? message.requestId : "invalid";
  try {
    if (message?.type === "ping") return reply({ requestId, ok: true, state: "ready",
      extensionId: chrome.runtime.id,
      extensionVersion: chrome.runtime.getManifest?.().version ?? "unknown" });
    if (message?.type === "discover-models" || message?.type === "chat-turn") {
      const command = validateOp(message);
      if (!command)
        return reply({ requestId, ok: false,
          error: OP_SITES.has(message.siteId)
            ? "BROWSER_REQUEST_INVALID" : "BROWSER_MAPPING_REQUIRED",
          dispatched: false });
      const result = await enqueueOp(requestId, command);
      return reply({ requestId, ...result });
    }
    // Own-property lookup only: "constructor"/"__proto__" must not
    // resolve through Object.prototype as a reviewed site.
    const site = typeof message?.siteId === "string"
      && Object.hasOwn(SITES, message.siteId) ? SITES[message.siteId] : null;
    if (!site || !["open-site", "site-state"].includes(message.type))
      return reply({ requestId, ok: false, error: "EXISTING_BROWSER_SITE_INVALID" });
    if (message.type === "open-site") {
      // Serialized with ops for this site: the find-then-create
      // check is atomic against other opens/ops, so no duplicate
      // tab is created. site-state stays unserialized (read-only,
      // creates nothing, must answer during a long turn).
      const result = await enqueueSite(message.siteId,
        () => openSite(message.siteId, site)).result;
      return reply({ requestId, ...result });
    }
    const tab = await findTab(message.siteId);
    if (!tab) return reply({ requestId, ok: true, siteId: message.siteId, origin: site.origin, state: "not-open", created: false, session: "browser-managed", guidance: "open-tab" });
    reply({ requestId, ok: true, siteId: message.siteId, created: false, ...(await tabState(tab, message.siteId)) });
  } catch {
    reply({ requestId, ok: false, error: "EXISTING_BROWSER_TAB_FAILED" });
  }
}
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
connect();
