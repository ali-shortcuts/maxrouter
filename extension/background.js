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
// window is ever opened, and no cookie/storage is accessed. Ops for
// the same site are serialized so two turns can never interleave in
// one tab, and a repeated in-flight requestId never dispatches twice.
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
async function tabState(tab, siteId) {
  let state = tab.status === "loading" ? "loading" : "unknown";
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: "maxrouter-state" });
    if (["ready", "challenge", "login-required", "loading", "unknown"].includes(result?.state)) state = result.state;
  } catch {}
  return { tabId: tab.id, windowId: tab.windowId, origin: SITES[siteId].origin, state,
    session: "browser-managed",
    guidance: state === "challenge" ? "manual-verification" : state === "login-required" ? "manual-sign-in" : "none" };
}
async function findTab(siteId) {
  const tabs = await chrome.tabs.query({ url: `${SITES[siteId].origin}/*` });
  if (!tabs.length) return null;
  // Prefer the tab the user is looking at: active tab of the focused
  // window, then any active tab, then most recently used.
  try {
    const focused = await chrome.windows.getLastFocused();
    const inFocused = tabs.find((tab) => tab.active && tab.windowId === focused?.id);
    if (inFocused) return inFocused;
  } catch {}
  return tabs.find((tab) => tab.active)
    || [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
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
const cleanShort = (value) => typeof value === "string"
  ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";
function validateOp(message) {
  const op = message.type;
  if (!OP_SITES.has(message.siteId)) return null;
  const model = {
    label: cleanShort(message.model?.label),
    value: cleanShort(message.model?.value)
  };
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
    if (models.some((model) => !model.label || !model.value))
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
  let tab = await findTab(command.siteId);
  if (!tab) {
    // Create only when absent, in the existing browser window.
    tab = await chrome.tabs.create(
      { url: SITES[command.siteId].url, active: true });
  }
  await focusTab(tab);
  const startedAt = Date.now();
  tab = await waitTabLoaded(tab.id, command.timeoutMs);
  if (!tab)
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE", dispatched: false };
  const message = { type: "maxrouter-op", op: command.op,
    siteId: command.siteId, model: command.model,
    prompt: command.prompt,
    timeoutMs: Math.max(1000, command.timeoutMs - (Date.now() - startedAt)) };
  // The content script bounds itself by timeoutMs; the grace period
  // only covers message delivery. A chat that outlives both is
  // uncertain and must never be resent.
  let timer = null;
  try {
    const result = await Promise.race([
      chrome.tabs.sendMessage(tab.id, message),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("op-timeout")),
          command.timeoutMs + 4000);
      })
    ]);
    return validateOpResult(result, command.op);
  } catch (error) {
    if (error?.message === "op-timeout") {
      return command.op === "chat-turn"
        ? { ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true }
        : { ok: false, error: "BROWSER_UI_TIMEOUT", dispatched: false };
    }
    // A closed message port mid-chat may mean the tab navigated after
    // dispatch: uncertain, never resent. No receiver at all (tab
    // predates the extension) means nothing was dispatched.
    if (command.op === "chat-turn"
      && /message port closed/i.test(error?.message || ""))
      return { ok: false, error: "BROWSER_TURN_UNCERTAIN", dispatched: true };
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE", dispatched: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// Serialize ops per site; a repeated in-flight requestId joins the
// same run instead of dispatching a second turn.
const siteQueues = new Map();
const inFlight = new Map();
function enqueueOp(requestId, command) {
  if (inFlight.has(requestId)) return inFlight.get(requestId);
  const previous = siteQueues.get(command.siteId) || Promise.resolve();
  const run = previous.then(() => runOp(command), () => runOp(command));
  siteQueues.set(command.siteId, run.then(() => {}, () => {}));
  inFlight.set(requestId, run);
  run.then(() => inFlight.delete(requestId),
    () => inFlight.delete(requestId));
  return run;
}
async function handle(message) {
  const requestId = typeof message?.requestId === "string" ? message.requestId : "invalid";
  try {
    if (message?.type === "ping") return reply({ requestId, ok: true, state: "ready" });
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
    const site = SITES[message?.siteId];
    if (!site || !["open-site", "site-state"].includes(message.type))
      return reply({ requestId, ok: false, error: "EXISTING_BROWSER_SITE_INVALID" });
    let tab = await findTab(message.siteId);
    let created = false;
    if (!tab && message.type === "open-site") {
      tab = await chrome.tabs.create({ url: site.url, active: true });
      created = true;
    }
    if (!tab) return reply({ requestId, ok: true, siteId: message.siteId, origin: site.origin, state: "not-open", created: false, session: "browser-managed", guidance: "open-tab" });
    if (message.type === "open-site") await focusTab(tab);
    reply({ requestId, ok: true, siteId: message.siteId, created, ...(await tabState(tab, message.siteId)) });
  } catch {
    reply({ requestId, ok: false, error: "EXISTING_BROWSER_TAB_FAILED" });
  }
}
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
connect();
