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
// message to the one managed tab MaxRouter itself opened for the
// site in the already-open Chrome/Edge; an unmanaged tab the user
// already had open is never adopted as the conversation and never
// dispatched into. When no managed tab exists one is created in
// the existing browser window. Connect (open-site) may focus the
// user's existing site tab for manual sign-in and watch it
// read-only through a sign-in redirect, but that watch tab is
// never pinned as the conversation. No second browser or
// window is ever opened, and no cookie/storage is accessed. Ops and
// open-site for the same site share one serialized queue so two
// turns never interleave in one tab and concurrent opens never
// create duplicate tabs; a repeated in-flight requestId never
// dispatches twice, and an op that waited in the queue past its
// deadline is dropped before dispatch, never sent late.
//
// Extension popup (popup.html, this extension only): runtime
// messages { type: "maxrouter-popup-status" | "maxrouter-popup-export" }
// are answered here with bridge status, a read-only per-site tab
// probe (never creates/focuses/pins a tab) and the last bridge
// error; the sanitized bug-monitor summary/export is served by the
// native host over bounded { type: "popup-status" | "popup-export",
// requestId } native messages, because the extension cannot read
// local files. No new permission: nativeMessaging + tabs only.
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
// Popup requests multiplexed over the same native port: the host
// answers { type: "popup-result", requestId, ok, payload | error };
// every other native message is a host command for handle().
const popupPending = new Map();
let popupSeq = 0;
// Bounded reconnect after a native-host disconnect (host crash,
// update replacing its files, browser restarting it): without it
// the bridge stayed dead until a popup open or browser restart
// happened to call connect() again. Backoff is capped and the
// attempt budget is finite, so a host that can never claim the
// IPC endpoint (another profile's host owns it) is not respawned
// forever; any explicit connect() (popup, update, startup) and
// any message actually received from the host reset the budget.
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
const RECONNECT_MAX_ATTEMPTS = 10;
let reconnectAttempts = 0;
let reconnectTimer = null;
function scheduleReconnect() {
  if (reconnectTimer !== null
    || reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) return;
  const delay = RECONNECT_DELAYS_MS[
    Math.min(reconnectAttempts, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    try { connect(); } catch { scheduleReconnect(); }
  }, delay);
}
function connect(explicit = false) {
  if (explicit) reconnectAttempts = 0;
  if (port) return port;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const connected = chrome.runtime.connectNative("com.maxrouter.browser");
  port = connected;
  connected.onDisconnect.addListener(() => {
    // A stale port disconnecting after a reconnect must not tear
    // down the live replacement or its waiters.
    if (port !== connected) return;
    port = null;
    for (const waiter of popupPending.values())
      waiter.reject(new Error("EXISTING_BROWSER_NOT_CONNECTED"));
    popupPending.clear();
    for (const waiter of updateWaiters.values())
      waiter({ ok: false, error: "SELF_UPDATE_FAILED" });
    updateWaiters.clear();
    scheduleReconnect();
  });
  connected.onMessage.addListener((message) => {
    // A message from the host proves this connection works; the
    // next disconnect starts its backoff from the beginning.
    reconnectAttempts = 0;
    if (message?.type === "popup-result") {
      const waiter = popupPending.get(message.requestId);
      if (!waiter) return;
      popupPending.delete(message.requestId);
      if (message.ok === true) waiter.resolve(message.payload);
      else waiter.reject(new Error(
        /^[A-Z][A-Z0-9_]{2,63}$/.test(message.error || "")
          ? message.error : "EXISTING_BROWSER_POPUP_FAILED"));
      return;
    }
    const updateWaiter = updateWaiters.get(message?.requestId);
    if (updateWaiter) {
      updateWaiters.delete(message.requestId);
      updateWaiter(message);
      return;
    }
    void handle(message);
  });
  return port;
}
function reply(value) {
  // Never create a port here: a reply that lands after the host
  // disconnected would spawn a fresh native host process with no
  // waiter on the other end. Reconnect is scheduleReconnect's job.
  if (!port) return;
  try { port.postMessage(value); } catch {}
}
function popupNativeRequest(type) {
  const requestId = `popup-${Date.now().toString(36)}-${++popupSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      popupPending.delete(requestId);
      reject(new Error("EXISTING_BROWSER_POPUP_TIMEOUT"));
    }, 8000);
    popupPending.set(requestId, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); }
    });
    try { connect(true).postMessage({ type, requestId }); }
    catch {
      popupPending.delete(requestId);
      clearTimeout(timer);
      reject(new Error("EXISTING_BROWSER_NOT_CONNECTED"));
    }
  });
}
// Last bridge error seen by this worker, for the popup: exact code,
// stage (bridge-<command>) and rejected field when known. Closed
// shapes only; cleared on worker restart, where the monitor's last
// error (served by the host) takes over.
const BRIDGE_FIELDS = new Set(["type", "requestId", "ok", "siteId",
  "tabId", "windowId", "origin", "state", "created", "error",
  "session", "guidance", "models", "text", "dispatched",
  "extensionId", "extensionVersion", "hostVersion",
  "contentExtensionVersion", "clientVersion", "contentVersionSkew",
  "versionSkew", "identityMismatch", "expectedExtensionId", "model",
  "label", "value", "prompt", "timeoutMs", "field", "unknown-field", "errorStage", "authState", "quotaGate"]);
const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "composer", "catalogue-validate", "send"]);
const AUTH_STATES = new Set(["guest-quota", "quota-limit",
  "login-wall", "password-form", "sign-in-control", "sign-in-page",
  "session-expired", "off-origin-redirect"]);
let lastBridgeError = null;
// The exact cause rides with the code: inner errorStage, authState
// and quotaGate are closed enums, threaded through this allowlist
// instead of being dropped between the content script and the
// popup (the popup then showed a bare code with no precise why).
function noteBridgeError(commandType, siteId, code, field, dispatched,
  cause = null) {
  if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(code || "")) return;
  lastBridgeError = {
    errorCode: code,
    stage: `bridge-${commandType}`,
    site: typeof siteId === "string" && Object.hasOwn(SITES, siteId)
      ? siteId : "unknown",
    ...(BRIDGE_FIELDS.has(field) ? { bridgeField: field } : {}),
    ...(ERROR_STAGES.has(cause?.errorStage)
      ? { errorStage: cause.errorStage } : {}),
    ...(AUTH_STATES.has(cause?.authState)
      ? { authState: cause.authState } : {}),
    ...(["guest", "limit"].includes(cause?.quotaGate)
      ? { quotaGate: cause.quotaGate } : {}),
    ...(typeof dispatched === "boolean" ? { dispatched } : {}),
    timestamp: new Date().toISOString()
  };
}
// Exact interstitial title shapes only: a user conversation
// titled "Security verification help" is not a challenge page.
const INTERSTITIAL_TITLE = /^(just a moment|attention required|checking your browser|security verification)([.!\u2026]+)?(\s*[|\u00b7-]\s*cloudflare)?$/i;
const tabOnSite = (tab, siteId) => {
  const url = typeof tab?.url === "string" ? tab.url : "";
  const origin = SITES[siteId].origin;
  return url === origin || url.startsWith(origin + "/")
    || url.startsWith(origin + "?") || url.startsWith(origin + "#");
};
const TAB_STATE_TIMEOUT_MS = 3000;
// Chrome/Edge wording when no content script is listening in the
// tab (orphaned by an extension update/reload, or never injected).
const isNoReceiverError = (error) =>
  /receiving end does not exist|could not establish connection/i
    .test(error?.message || "");
function sendTabMessage(tabId, message, timeoutMs) {
  let timer = null;
  return Promise.race([
    chrome.tabs.sendMessage(tabId, message),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("tab-state-timeout")), timeoutMs);
    })
  ]).finally(() => { if (timer) clearTimeout(timer); });
}
async function tabState(tab, siteId) {
  // Pinned tab off-origin (Continue-with-Google redirect): the
  // extension has no host permission there, so URL/title may be
  // unreadable. It is the same tab mid-sign-in, never "not-open"
  // and never a reason to create a duplicate tab.
  if (!tabOnSite(tab, siteId))
    return { tabId: tab.id, windowId: tab.windowId,
      origin: SITES[siteId].origin, state: "login-required",
      authState: "off-origin-redirect",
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
  let authState;
  let quotaGate;
  let guidance = "none";
  try {
    // Bounded: a hung renderer must not poison the per-site queue
    // or the popup probe waiting on this state reply.
    const result = await sendTabMessage(tab.id,
      { type: "maxrouter-state" }, TAB_STATE_TIMEOUT_MS);
    if (["ready", "challenge", "login-required", "terms-required",
      "rate-limited", "loading", "unknown"].includes(result?.state))
      state = result.state;
    // Forward only the closed two-number display-version shape (or
    // "unknown"); a stale content script left in this already-open
    // tab after an extension reload then reports its real version
    // instead of the value being dropped here.
    if (AUTH_STATES.has(result?.authState)) authState = result.authState;
    if (["guest", "limit"].includes(result?.quotaGate))
      quotaGate = result.quotaGate;
    if (typeof result?.extensionVersion === "string"
      && /^(?:\d+\.\d+|unknown)$/.test(result.extensionVersion))
      contentExtensionVersion = result.extensionVersion;
  } catch (error) {
    // No receiver in a finished-loading tab: the content script
    // was orphaned by an extension update/reload (or the tab
    // predates the extension). That is a distinct, recoverable
    // state — reloading the tab re-injects the current script —
    // not a generic unknown the gate waits on forever. While the
    // tab is still loading, no receiver is expected, not orphaned.
    if (isNoReceiverError(error) && tab.status !== "loading") {
      state = "reload-required";
      guidance = "reload-tab";
    }
  }
  return { tabId: tab.id, windowId: tab.windowId, origin: SITES[siteId].origin, state,
    ...(["login-required", "rate-limited"].includes(state) && authState
      ? { authState } : {}),
    ...(["login-required", "rate-limited"].includes(state) && quotaGate
      ? { quotaGate } : {}),
    ...(contentExtensionVersion !== undefined
      ? { contentExtensionVersion } : {}),
    session: "browser-managed",
    guidance: state === "challenge" ? "manual-verification"
      : state === "login-required" ? "manual-sign-in"
      : state === "terms-required" ? "manual-terms"
      : state === "rate-limited" ? "quota-reset" : guidance };
}
// Tab ownership, two distinct identities per site:
//
// Managed tab (pinnedTabs): the tab MaxRouter itself opened for
// discovery/chat. It is the ONLY tab an op may dispatch into, so
// a follow-up continues MaxRouter's own conversation and never
// the user's pre-existing thread. The pin is set only at tab
// creation by this worker; an unmanaged user tab is never adopted
// (the old findTab pinned whatever same-site tab was focused, so
// the next chat silently continued the user's own conversation).
//
// Sign-in watch tab (watchTabs): Connect may focus the user's
// existing site tab so they can sign in manually there, and
// site-state/probe then watch that same tab read-only through an
// off-origin Continue-with-Google redirect. A watch tab is never
// dispatched into; once sign-in completes, discovery opens a
// managed tab in the same browser session.
//
// Both maps are worker-memory only (no storage permission): after
// a worker restart no tab is provably MaxRouter's, so the next op
// opens a fresh managed tab instead of guessing ownership.
const PIN_OFF_ORIGIN_GRACE_MS = 5 * 60 * 1000;
const pinnedTabs = new Map();
const pinnedOffOriginSince = new Map();
const watchTabs = new Map();
const watchOffOriginSince = new Map();
function pinTab(siteId, tabId) {
  pinnedTabs.set(siteId, tabId);
  pinnedOffOriginSince.delete(siteId);
  // A managed tab supersedes any sign-in watch for the site.
  watchTabs.delete(siteId);
  watchOffOriginSince.delete(siteId);
}
async function tabById(tabId) {
  if (tabId === undefined) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab) return tab;
  } catch {}
  return null;
}
// Prefer the tab the user is looking at: active tab of the focused
// window, then any active tab, then most recently used. Used only
// to choose which existing tab Connect focuses for manual
// sign-in and which tab read-only state reports; never to pick a
// dispatch target.
async function preferredTab(tabs) {
  try {
    const focused = await chrome.windows.getLastFocused();
    const inFocused = tabs.find((tab) => tab.active && tab.windowId === focused?.id);
    if (inFocused) return inFocused;
  } catch {}
  return tabs.find((tab) => tab.active)
    || [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]
    || null;
}
async function existingSiteTab(siteId) {
  const tabs = await chrome.tabs.query({ url: `${SITES[siteId].origin}/*` });
  return preferredTab(tabs.filter((tab) => tabOnSite(tab, siteId)));
}
// The managed tab, or null. An off-origin managed tab inside its
// sign-in grace (or with no on-origin alternative) is still the
// managed tab, so sign-in waits in that same tab and no duplicate
// is created. Past the grace, with another on-origin tab present,
// the pin is dropped rather than moved: the user navigated
// MaxRouter's tab away for good, and adopting the other tab would
// dispatch into a thread MaxRouter did not open. The next op
// creates a fresh managed tab.
async function managedTab(siteId) {
  const pinned = await tabById(pinnedTabs.get(siteId));
  if (!pinned) {
    pinnedTabs.delete(siteId);
    pinnedOffOriginSince.delete(siteId);
    return null;
  }
  if (tabOnSite(pinned, siteId)) {
    pinnedOffOriginSince.delete(siteId);
    return pinned;
  }
  const since = pinnedOffOriginSince.get(siteId);
  if (since === undefined) {
    pinnedOffOriginSince.set(siteId, Date.now());
    return pinned;
  }
  if (Date.now() - since < PIN_OFF_ORIGIN_GRACE_MS) return pinned;
  const other = await existingSiteTab(siteId).catch(() => null);
  if (!other || other.id === pinned.id) return pinned;
  pinnedTabs.delete(siteId);
  pinnedOffOriginSince.delete(siteId);
  return null;
}
// The sign-in watch tab, or null. Off-origin inside the grace it
// is still watched (Continue-with-Google redirect); past the
// grace, with a healthy on-origin tab present, the watch is
// dropped so state/connect move on instead of bricking on a tab
// the user navigated away for good. Dropping a watch never pins
// or adopts the healthy tab.
async function liveWatchTab(siteId) {
  const watch = await tabById(watchTabs.get(siteId));
  if (!watch) {
    watchTabs.delete(siteId);
    watchOffOriginSince.delete(siteId);
    return null;
  }
  if (tabOnSite(watch, siteId)) {
    watchOffOriginSince.delete(siteId);
    return watch;
  }
  const since = watchOffOriginSince.get(siteId);
  if (since === undefined) {
    watchOffOriginSince.set(siteId, Date.now());
    return watch;
  }
  if (Date.now() - since < PIN_OFF_ORIGIN_GRACE_MS) return watch;
  const other = await existingSiteTab(siteId).catch(() => null);
  if (!other || other.id === watch.id) return watch;
  watchTabs.delete(siteId);
  watchOffOriginSince.delete(siteId);
  return null;
}
// Read-only identity for site-state/probe: managed tab first, then
// the sign-in watch tab (even off-origin mid-redirect), then any
// existing site tab. Reporting a tab's state never pins it.
async function observedTab(siteId) {
  const managed = await managedTab(siteId);
  if (managed) return managed;
  const watch = await liveWatchTab(siteId);
  if (watch) return watch;
  return existingSiteTab(siteId);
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
// One aligned timeout bound end to end, mirroring the host
// runtime (EXISTING_BROWSER_LIMITS: 1000..600000ms). The old
// per-op clamps (discovery 120s, chat 300s) silently shortened a
// legal host timeout, so the extension reported a timeout the
// host never asked for. A value outside the bound is refused
// precisely, naming timeoutMs; it is never clamped into a
// different deadline.
const TIMEOUT_MIN_MS = 1000;
const TIMEOUT_MAX_MS = 600000;
const validTimeoutMs = (value) => Number.isInteger(value)
  && value >= TIMEOUT_MIN_MS && value <= TIMEOUT_MAX_MS;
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
  if (model.label.length > 200 || model.value.length > 200)
    return { invalidField: "model" };
  if (message.timeoutMs !== undefined
    && !validTimeoutMs(message.timeoutMs))
    return { invalidField: "timeoutMs" };
  if (op === "discover-models") {
    return { op, siteId: message.siteId, model,
      timeoutMs: message.timeoutMs ?? 30000 };
  }
  const prompt = typeof message.prompt === "string" ? message.prompt : "";
  if ((!model.label && !model.value) || !prompt.trim()
    || prompt.length > MAX_PROMPT_CHARS)
    return { invalidField: !model.label && !model.value
      ? "model" : "prompt" };
  return { op, siteId: message.siteId, model, prompt,
    timeoutMs: message.timeoutMs ?? 180000 };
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
    // The exact failing field rides only to this worker's popup
    // last-error (handle strips it before the native reply, whose
    // closed shape has no field entry).
    return { ok: false, error: result.error,
      dispatched: result.dispatched,
      ...(ERROR_STAGES.has(result.errorStage)
        ? { errorStage: result.errorStage } : {}),
      ...(AUTH_STATES.has(result.authState)
        ? { authState: result.authState } : {}),
      ...(["guest", "limit"].includes(result.quotaGate)
        ? { quotaGate: result.quotaGate } : {}),
      ...(BRIDGE_FIELDS.has(result.field)
        ? { field: result.field } : {}) };
  return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched,
    ...(BRIDGE_FIELDS.has(result.field) ? { field: result.field } : {}) };
}
async function runOp(command) {
  // The deadline starts when the op is queued, not when it reaches
  // the head of the per-site queue: an op that waited past its
  // deadline (the host has already given up on it) is dropped
  // before dispatch, never sent late into the tab. The margin is
  // 250ms, not 1000ms: timeoutMs:1000 is a legal minimum op, and
  // a 1000ms margin dropped every such op before dispatch.
  const remainingMs = () => command.deadlineAt - Date.now();
  const dropped = () => ({ ok: false,
    error: "BROWSER_UI_TIMEOUT", dispatched: false });
  if (remainingMs() < 250) return dropped();
  let tab;
  try {
    // Dispatch target is the managed tab only; an unmanaged user
    // tab is never adopted, however focused it is.
    tab = await managedTab(command.siteId);
    if (!tab) {
      // Create only when absent, in the existing browser window.
      tab = await chrome.tabs.create(
        { url: SITES[command.siteId].url, active: true });
      pinTab(command.siteId, tab.id);
    }
    if (!tabOnSite(tab, command.siteId)) {
      // Pinned tab is mid-sign-in off-origin: proven not dispatched,
      // so the host waits in that same tab and resumes exactly once.
      await focusTab(tab).catch(() => {});
      return { ok: false, error: "BROWSER_LOGIN_REQUIRED",
        dispatched: false, authState: "off-origin-redirect" };
    }
    await focusTab(tab);
    if (remainingMs() < 250) return dropped();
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
  if (remainingMs() < 250) return dropped();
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
    // No receiver at all: the tab's content script was orphaned
    // by an extension update/reload, so nothing was dispatched
    // and reloading that tab is the exact next step — name it
    // instead of a generic tab-unavailable.
    if (isNoReceiverError(error))
      return { result: { ok: false,
        error: "BROWSER_TAB_RELOAD_REQUIRED", dispatched: false },
        settled };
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
  // Dedupe binds the whole command, not the requestId alone: the
  // same requestId carrying a different site/op/model/prompt is
  // a different turn, and joining it to the first run would
  // report the first turn's answer for a prompt never dispatched.
  // It fails closed precisely instead of dispatching or joining.
  const fingerprint = JSON.stringify([command.op, command.siteId,
    command.model, command.prompt ?? null]);
  const existing = inFlight.get(requestId);
  if (existing) {
    return existing.fingerprint === fingerprint
      ? existing.result
      : Promise.resolve({ ok: false,
          error: "BROWSER_REQUEST_INVALID", dispatched: false,
          field: "requestId" });
  }
  command.deadlineAt = Date.now() + command.timeoutMs;
  const { result, settled } = enqueueSite(command.siteId,
    () => runOp(command));
  const entry = { fingerprint, result };
  inFlight.set(requestId, entry);
  // The dedupe entry lives until the tab op settles, not until the
  // reply: after an op-timeout (uncertain) reply the dispatch may
  // still be running in the tab, and a repeated requestId in that
  // window previously queued a second dispatch behind settlement.
  settled.then(() => {
    if (inFlight.get(requestId) === entry) inFlight.delete(requestId);
  });
  return result;
}
// Queued open-site deadline: the host IPC wait for open-site is
// 15s, but open shares the per-site queue with ops that may run
// for minutes. Without a deadline a queued open executed long
// after the host gave up, creating/focusing a tab nobody was
// waiting for. The default stays inside the host wait; a caller
// may name a shorter bounded timeoutMs. An expired open is
// dropped before any create/focus side effect.
const OPEN_SITE_DEADLINE_MS = 12000;
async function openSite(siteId, site, deadlineAt) {
  const expired = () => Date.now() >= deadlineAt;
  const dropped = () => ({ ok: false, error: "BROWSER_UI_TIMEOUT",
    dispatched: false, field: "timeoutMs" });
  if (expired()) return dropped();
  let tab = await managedTab(siteId);
  let created = false;
  if (!tab) {
    // No managed tab: focus the sign-in watch tab if one is
    // already being watched (it may be off-origin mid-redirect),
    // else the user's existing site tab for manual sign-in. That
    // tab becomes the watch tab only; it is never pinned as the
    // conversation and never dispatched into.
    tab = await liveWatchTab(siteId);
    if (!tab) {
      tab = await existingSiteTab(siteId);
      if (tab) watchTabs.set(siteId, tab.id);
    }
  }
  if (!tab) {
    if (expired()) return dropped();
    tab = await chrome.tabs.create({ url: site.url, active: true });
    pinTab(siteId, tab.id);
    created = true;
  }
  if (expired()) return dropped();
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
      if (!command || command.invalidField) {
        const error = OP_SITES.has(message.siteId)
          ? "BROWSER_REQUEST_INVALID" : "BROWSER_MAPPING_REQUIRED";
        // The exact rejected field (e.g. timeoutMs past the
        // aligned 600s bound) is named for the popup/monitor
        // instead of a bare invalid-request code.
        noteBridgeError(message.type, message.siteId, error,
          command?.invalidField
            ?? (BRIDGE_FIELDS.has(message.field) ? message.field : null),
          false);
        return reply({ requestId, ok: false, error, dispatched: false });
      }
      const result = await enqueueOp(requestId, command);
      if (result.ok === false)
        noteBridgeError(message.type, message.siteId, result.error,
          result.field, result.dispatched, result);
      const { field: _localField, ...wire } = result;
      return reply({ requestId, ...wire });
    }
    // Own-property lookup only: "constructor"/"__proto__" must not
    // resolve through Object.prototype as a reviewed site.
    const site = typeof message?.siteId === "string"
      && Object.hasOwn(SITES, message.siteId) ? SITES[message.siteId] : null;
    if (!site || !["open-site", "site-state"].includes(message.type)) {
      noteBridgeError(
        ["open-site", "site-state"].includes(message?.type)
          ? message.type : "ping",
        message?.siteId, "EXISTING_BROWSER_SITE_INVALID", "siteId", false);
      return reply({ requestId, ok: false, error: "EXISTING_BROWSER_SITE_INVALID" });
    }
    if (message.type === "open-site") {
      if (message.timeoutMs !== undefined
        && !validTimeoutMs(message.timeoutMs)) {
        noteBridgeError(message.type, message.siteId,
          "BROWSER_REQUEST_INVALID", "timeoutMs", false);
        return reply({ requestId, ok: false,
          error: "BROWSER_REQUEST_INVALID", dispatched: false });
      }
      // Serialized with ops for this site: the find-then-create
      // check is atomic against other opens/ops, so no duplicate
      // tab is created. The deadline starts at enqueue: an open
      // still queued after it is dropped, never executed late
      // after the host IPC wait already timed out. site-state
      // stays unserialized (read-only, creates nothing, must
      // answer during a long turn).
      const deadlineAt = Date.now()
        + (message.timeoutMs ?? OPEN_SITE_DEADLINE_MS);
      const result = await enqueueSite(message.siteId,
        () => openSite(message.siteId, site, deadlineAt)).result;
      if (result.ok === false)
        noteBridgeError(message.type, message.siteId, result.error,
          result.field, result.dispatched, result);
      const { field: _openField, ...wire } = result;
      return reply({ requestId, ...wire });
    }
    // Read-only poll: never pin or adopt. It reports the managed
    // tab, else the sign-in watch tab, else any existing site
    // tab, without making any of them the conversation.
    const tab = await observedTab(message.siteId);
    if (!tab) return reply({ requestId, ok: true, siteId: message.siteId, origin: site.origin, state: "not-open", created: false, session: "browser-managed", guidance: "open-tab" });
    reply({ requestId, ok: true, siteId: message.siteId, created: false, ...(await tabState(tab, message.siteId)) });
  } catch {
    noteBridgeError(
      ["ping", "open-site", "site-state", "discover-models", "chat-turn"]
        .includes(message?.type) ? message.type : "ping",
      message?.siteId, "EXISTING_BROWSER_TAB_FAILED", null,
      message?.type === "chat-turn" ? null : false);
    reply({ requestId, ok: false, error: "EXISTING_BROWSER_TAB_FAILED" });
  }
}
// ---- Extension popup ----
// Read-only per-site probe: managed tab first, then the sign-in
// watch tab, else any existing tab for the origin. Never creates,
// focuses, pins or adopts a tab, and never reads page text: state
// comes from the same closed tabState shape site-state uses. The
// exact gate cause (authState/quotaGate) rides through instead of
// being dropped between tabState and the popup.
async function probeSite(siteId) {
  try {
    const tab = await observedTab(siteId);
    if (!tab) return { siteId, state: "not-open", guidance: "open-tab" };
    const state = await tabState(tab, siteId);
    return { siteId, state: state.state, guidance: state.guidance,
      ...(AUTH_STATES.has(state.authState)
        ? { authState: state.authState } : {}),
      ...(["guest", "limit"].includes(state.quotaGate)
        ? { quotaGate: state.quotaGate } : {}),
      ...(state.contentExtensionVersion !== undefined
        ? { contentExtensionVersion: state.contentExtensionVersion }
        : {}) };
  } catch {
    return { siteId, state: "unknown", guidance: "none" };
  }
}
const POPUP_VERSION = /^(?:\d+\.\d+|unknown)$/;
const popupVersion = (value) =>
  typeof value === "string" && POPUP_VERSION.test(value)
    ? value : "unknown";
// Closed-shape projection of the host's popup payload before it
// reaches the popup page: enums, versions, timestamps and counts
// only, rebuilt field by field.
function sanitizeMonitorEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event))
    return null;
  const token = (value, pattern) =>
    typeof value === "string" && pattern.test(value) ? value : null;
  return {
    timestamp: typeof event.timestamp === "string"
      && !Number.isNaN(Date.parse(event.timestamp))
      ? event.timestamp : null,
    site: Object.hasOwn(SITES, event.site) || event.site === "unknown"
      ? event.site : null,
    operation: token(event.operation, /^[a-z][a-z0-9-]{0,63}$/),
    stage: token(event.stage, /^[a-z][a-z0-9-]{0,63}$/),
    outcome: token(event.outcome, /^[a-z][a-z0-9-]{0,63}$/),
    errorCode: token(event.errorCode, /^[A-Z][A-Z0-9_]{2,63}$/),
    bridgeCommand: token(event.bridgeCommand, /^[a-z][a-z0-9-]{0,63}$/),
    bridgeField: BRIDGE_FIELDS.has(event.bridgeField)
      ? event.bridgeField : null,
    // Exact cause, closed enums only: inner control stage, auth
    // sub-cause and quota gate survive the host -> worker -> popup
    // projection instead of flattening to a bare error code.
    errorStage: ERROR_STAGES.has(event.errorStage)
      ? event.errorStage : null,
    authState: AUTH_STATES.has(event.authState)
      ? event.authState : null,
    quotaGate: ["guest", "limit"].includes(event.quotaGate)
      ? event.quotaGate : null,
    cause: token(event.cause, /^[a-z][a-z0-9-]{0,63}$/),
    nextAction: token(event.nextAction, /^[a-z][a-z0-9-]{0,63}$/),
    dispatched: typeof event.dispatched === "boolean"
      ? event.dispatched : null
  };
}
function sanitizeMonitor(monitor, recentLimit) {
  if (!monitor || typeof monitor !== "object" || Array.isArray(monitor))
    return null;
  // Invalid counts stay null (unknown), never an invented 0.
  const count = (value) => Number.isInteger(value) && value >= 0
    && value <= 1000000 ? value : null;
  const totals = monitor.totals || {};
  return {
    totals: { events: count(totals.events),
      failures: count(totals.failures),
      successes: count(totals.successes) },
    lastAt: typeof monitor.lastAt === "string"
      && !Number.isNaN(Date.parse(monitor.lastAt))
      ? monitor.lastAt : null,
    lastError: sanitizeMonitorEvent(monitor.lastError),
    recent: (Array.isArray(monitor.recent) ? monitor.recent : [])
      .slice(-recentLimit).map(sanitizeMonitorEvent).filter(Boolean)
  };
}
async function popupStatus() {
  const extensionVersion = popupVersion(
    chrome.runtime.getManifest?.().version);
  const [sites, host] = await Promise.all([
    Promise.all(Object.keys(SITES).map(probeSite)),
    popupNativeRequest("popup-status").catch((error) => ({ error }))
  ]);
  if (host?.error || host?.schema !== "maxrouter-extension-popup-v1") {
    const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(host?.error?.message || "")
      ? host.error.message : "EXISTING_BROWSER_NOT_CONNECTED";
    // The probe's own failure is bridge status, not the last
    // operation error: it must not overwrite a real recorded error.
    return { ok: true, extensionVersion,
      bridge: { connected: false, hostVersion: "unknown",
        clientVersion: "unknown", clientSeenAt: null, error: code },
      sites, lastError: lastBridgeError, monitor: null,
      recordingEnabled: null };
  }
  const monitor = sanitizeMonitor(host.monitor, 20);
  return { ok: true, extensionVersion,
    bridge: { connected: true,
      hostVersion: popupVersion(host.hostVersion),
      clientVersion: popupVersion(host.clientVersion),
      clientSeenAt: typeof host.clientSeenAt === "string"
        && !Number.isNaN(Date.parse(host.clientSeenAt))
        ? host.clientSeenAt : null },
    sites,
    // The worker's own last error is fresher than the monitor's;
    // after a worker restart the monitor's last error stands.
    lastError: lastBridgeError ?? monitor?.lastError ?? null,
    monitor,
    recordingEnabled: typeof host.recordingEnabled === "boolean"
      ? host.recordingEnabled : null };
}
async function popupExport() {
  const extensionVersion = popupVersion(
    chrome.runtime.getManifest?.().version);
  const [sites, host] = await Promise.all([
    Promise.all(Object.keys(SITES).map(probeSite)),
    popupNativeRequest("popup-export")
  ]);
  if (host?.schema !== "maxrouter-popup-bug-export-v1")
    throw new Error("EXISTING_BROWSER_POPUP_EXPORT_FAILED");
  const monitor = sanitizeMonitor(
    { ...host.monitor, recent: host.events }, 100);
  return { ok: true, export: {
    schema: host.schema,
    generatedAt: typeof host.generatedAt === "string"
      && !Number.isNaN(Date.parse(host.generatedAt))
      ? host.generatedAt : new Date().toISOString(),
    versions: { extension: extensionVersion,
      host: popupVersion(host.versions?.host),
      client: popupVersion(host.versions?.client) },
    sites,
    lastError: lastBridgeError ?? monitor?.lastError ?? null,
    monitor: monitor ? { totals: monitor.totals,
      lastAt: monitor.lastAt, lastError: monitor.lastError } : null,
    events: monitor?.recent ?? [],
    privacy: "Allowlist only: no prompt/reply content, cookies, "
      + "tokens, passwords, page text, profile/conversation IDs, "
      + "URLs or local paths. Nothing was uploaded."
  } };
}
// Popup page of this extension only: content scripts and other
// extensions can never drive the popup/update channels. Fail
// closed when the popup URL cannot be proven (no getURL): an
// undefined sender.url must never compare equal to an undefined
// expected URL and pass.
function isPopupSender(sender) {
  const popupUrl = chrome.runtime.getURL?.("popup.html");
  return typeof popupUrl === "string" && popupUrl.length > 0
    && sender?.id === chrome.runtime.id
    && sender?.url === popupUrl;
}
chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
  if (!isPopupSender(sender)) return;
  if (message?.type === "maxrouter-popup-status") {
    popupStatus().then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.type === "maxrouter-popup-export") {
    popupExport().then(sendResponse, (error) => sendResponse({
      ok: false,
      error: /^[A-Z][A-Z0-9_]{2,63}$/.test(error?.message || "")
        ? error.message : "EXISTING_BROWSER_POPUP_EXPORT_FAILED" }));
    return true;
  }
});
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(() => {
  connect();
  void checkForUpdate();
});
chrome.runtime.onStartup.addListener(() => {
  connect();
  void checkForUpdate();
});
// connect() + the startup update check run at the end of this
// file, after the update section's state is initialized.

// --- Self-update -------------------------------------------------
// The popup (update.js) sends maxrouter-update-check /
// maxrouter-update-apply here; this worker forwards the closed
// {type, requestId} shape to the native host, which owns the
// pinned GitHub check/download/verify/replace (see
// src/browser/self-update.mjs). The extension itself never
// fetches the network and needs no extra permission: the badge
// and popup come from the manifest action. An unpacked extension
// cannot use Chrome Web Store silent updates, so after a
// successful apply this worker reloads the extension and the
// fresh worker's startup check above is the re-ping verify.
const updateWaiters = new Map();
let updateState = null;
let updateInFlight = null;
let updateInFlightType = null;
function setUpdateBadge(state) {
  // Action APIs return promises: a rejection (no action surface,
  // worker tearing down) must be swallowed, not surface as an
  // unhandled rejection in the worker. try/catch alone only
  // covers the synchronous throw.
  const swallow = (value) => {
    try { void Promise.resolve(value).catch(() => {}); } catch {}
  };
  try {
    const available = state?.ok === true
      && state.state === "update-available";
    swallow(chrome.action?.setBadgeText(
      { text: available ? "NEW" : "" }));
    swallow(chrome.action?.setTitle({ title: available
      ? `MaxRouter update available: ${state.latestVersion || "new version"}`
      : "MaxRouter" }));
    if (available)
      swallow(chrome.action?.setBadgeBackgroundColor(
        { color: "#b3261e" }));
  } catch {}
}
// Timeouts cover the native host's own worst case
// (src/browser/self-update.mjs SELF_UPDATE_LIMITS): every fetch
// hop gets its own timeout and up to 5 redirects are followed,
// so one fetch can take 6 hops. Check = release fetch
// 6 x 30s = 180s. Apply = release fetch 180s + tarball download
// 6 x 120s + SBOM download 6 x 120s = 1620s, plus local
// extract/verify/replace. The old 45s/240s bounds fired first on
// a slow connection: the user was told the update failed while
// the host went on to replace the files, leaving new files under
// a still-running old extension.
const UPDATE_CHECK_TIMEOUT_MS = 210000;
const UPDATE_APPLY_TIMEOUT_MS = 1800000;
const UPDATE_LATE_REPLY_GRACE_MS = 900000;
let updateSeq = 0;
function scheduleExtensionReload() {
  // Let the popup render the result, then reload so Chrome picks
  // up the replaced extension files. Sign-ins and the
  // native-host registration are untouched by a reload; open
  // site tabs keep an orphaned content script until reloaded,
  // which tabState now names as reload-required/reload-tab.
  setTimeout(() => chrome.runtime.reload(), 1000);
}
function requestUpdate(type, timeoutMs, force = false) {
  // One request at a time, but an apply must never silently
  // resolve as the check that happened to be in flight (or the
  // reverse): a different type queues behind the current one.
  if (updateInFlight) {
    if (updateInFlightType === type) return updateInFlight;
    return updateInFlight.then(() => requestUpdate(type, timeoutMs, force));
  }
  updateInFlightType = type;
  const seq = ++updateSeq;
  const requestId = `upd-${Date.now().toString(36)}-`
    + Math.random().toString(36).slice(2, 10);
  updateInFlight = new Promise((resolve) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // The waiter stays registered: if the host still answers
      // late, a late "updated" must reload the extension instead
      // of being orphaned under replaced files. The timeout
      // error names the operation that timed out. Registration
      // is still bounded: a host that never answers must not
      // leak one waiter per timed-out request forever, so the
      // late window closes after a further grace period (the
      // popup skew row then names any replaced-but-not-reloaded
      // copy instead of hiding it).
      const lateTimer = setTimeout(() => {
        updateWaiters.delete(requestId);
      }, UPDATE_LATE_REPLY_GRACE_MS);
      lateTimer?.unref?.();
      resolve({ ok: false, error: type === "self-update-apply"
        ? "SELF_UPDATE_APPLY_TIMEOUT" : "SELF_UPDATE_CHECK_TIMEOUT" });
    }, timeoutMs);
    updateWaiters.set(requestId, (message) => {
      clearTimeout(timer);
      updateWaiters.delete(requestId);
      const state = message && typeof message === "object"
        ? message : { ok: false, error: "SELF_UPDATE_FAILED" };
      if (!timedOut) { resolve(state); return; }
      // Late reply after the caller already got the timeout.
      if (seq === updateSeq) {
        updateState = state;
        setUpdateBadge(state);
      }
      if (type === "self-update-apply" && state.ok === true
        && state.state === "updated")
        scheduleExtensionReload();
    });
    try {
      connect(true).postMessage({ type, requestId, ...(force ? { force: true } : {}) });
    } catch {
      clearTimeout(timer);
      updateWaiters.delete(requestId);
      resolve({ ok: false, error: "SELF_UPDATE_FAILED" });
    }
  }).then((state) => {
    updateInFlight = null;
    updateInFlightType = null;
    if (seq === updateSeq && state?.ok === true) {
      updateState = state;
      setUpdateBadge(state);
    } else if (seq === updateSeq
      && updateState?.state === "update-available") {
      // A failed recheck does not un-know a known update: keep the
      // badge and the Update button until a check proves otherwise.
      setUpdateBadge(updateState);
    } else if (seq === updateSeq) {
      updateState = state;
      setUpdateBadge(state);
    }
    return state;
  });
  return updateInFlight;
}
function checkForUpdate(force = false) {
  return requestUpdate("self-update-check", UPDATE_CHECK_TIMEOUT_MS, force);
}
async function applyUpdate() {
  const state = await requestUpdate(
    "self-update-apply", UPDATE_APPLY_TIMEOUT_MS);
  if (state?.ok === true && state.state === "updated")
    scheduleExtensionReload();
  return state;
}
chrome.runtime.onMessage?.addListener((message, sender, sendResponse) => {
  // Popup page of this extension only, same as the popup-status
  // channel: a content script in a site tab (or another
  // extension) must never trigger a self-update apply/reload.
  if (!isPopupSender(sender)) return false;
  if (message?.type === "maxrouter-update-check") {
    void checkForUpdate(true).then(sendResponse);
    return true;
  }
  if (message?.type === "maxrouter-update-apply") {
    void applyUpdate().then(sendResponse);
    return true;
  }
  if (message?.type === "maxrouter-update-state") {
    sendResponse(updateState
      ?? { ok: false, error: "SELF_UPDATE_CHECK_FAILED" });
    return false;
  }
  return false;
});
connect();
// No check on plain worker load: MV3 workers restart often, and
// the install/startup/popup checks (plus the native host's 6-hour
// cache) already surface every release. After a self-update the
// apply reply itself clears the badge before the reload, and the
// next popup open force-checks against the new native host.
