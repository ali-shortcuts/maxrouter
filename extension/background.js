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
// dispatched into, and a managed tab the user navigated to a
// foreign/personal thread (or off-site to a non-auth page) is
// never dispatched into either: continuations refuse at
// pinned-thread-drift/pinned-tab-off-origin, a fresh turn replaces
// the tab, and an off-origin pin past its sign-in grace drops
// instead of bricking as a permanent login gate. That holds before
// any thread is proven too (H67-1): a managed tab already showing
// a thread identity MaxRouter never dispatched into is unproven,
// so a non-fresh chat refuses and a fresh turn or discovery
// replaces the tab instead of clicking inside that thread; and a
// turn that lands on a different thread than it was dispatched
// into never blesses that foreign thread as proven (H67-2).
// Thread proof judges the EFFECTIVE url (pendingUrl wins,
// H72-2): a tab still navigating toward a personal thread is
// already that thread for proof purposes, and a tab still
// navigating anywhere is never dispatched into at
// pinned-tab-navigating once the bounded load wait runs out.
// When no managed
// tab exists one is created in the existing browser window.
// Connect (open-site) may focus the
// user's existing site tab for manual sign-in and watch it
// read-only through a sign-in redirect, but that watch tab is
// never pinned as the conversation. No second browser or
// window is ever opened, and no cookie/storage is accessed. Ops and
// open-site for the same site share one serialized queue so two
// turns never interleave in one tab and concurrent opens never
// create duplicate tabs; a repeated in-flight requestId never
// dispatches twice (a mismatched duplicate of a running chat
// fails dispatch-unknown, never not-dispatched, and a settled
// verdict is tombstoned briefly for a late exact repeat), the
// per-site queue is bounded (excess fails queue-capacity,
// not-dispatched), and an op that waited in the queue past its
// deadline is answered at expiry and dropped before dispatch,
// never sent late. If the
// native host disconnects, queued work for that host generation
// is cancelled before dispatch (proven not dispatched, safe to
// retry after reconnect) and never replayed by the reconnect; a
// chat already sent to the tab fails dispatch-unknown instead,
// never as not-dispatched, so it is not resent.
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
// Fail-closed by design: tab open/state only. Discovery/chat refuse
// with the exact unsupported code + per-site inner stage, zero models,
// zero dispatch; a login/layout observation never masks that verdict.
const UNSUPPORTED_SITES = new Set(["g4f", "askai", "t3-chat", "infinall"]);
const unsupportedStage = (siteId, op) =>
  `${siteId}-unsupported-${op === "chat-turn" ? "chat" : "discovery"}`;
const MAX_PROMPT_CHARS = 120000;
const MAX_TEXT_CHARS = 200000;
const MAX_MODELS = 500;
let port = null;
// Each native port is one host generation. Queued site work is
// bound to the generation that asked for it: when that port
// disconnects the work is cancelled (see cancelSiteWork below),
// a reconnect never replays it, and a late reply is never posted
// into the replacement host, which has no waiter for it.
let portGenerationSeq = 0;
let liveGeneration = 0;
const pendingSiteWork = new Set();
// MV3 worker keepalive (H83-14): Chrome terminates an idle
// service worker after roughly 30 seconds without activity and
// may cap a single long operation near five minutes, while a
// chat op here may legitimately run up to 600s and a self-update
// apply up to 1800s. Every piece of state that makes those ops
// safe -- the native port, per-site queues, in-flight dedupe and
// settled tombstones, tab pins and established threads -- lives
// only in this worker's memory (the manifest grants no storage,
// alarms or offscreen permission), so a worker kill mid-op loses
// the verdict channel and the do-not-resend record together.
// While accepted site work or a self-update request is pending,
// a bounded interval therefore makes one no-op extension API
// call (chrome.runtime.getPlatformInfo, no permission needed)
// every 20s: extension API activity resets the MV3 idle timer.
// The interval exists only while a hold is outstanding and is
// cleared the moment the last hold releases, so an idle worker
// still terminates normally and nothing is kept alive forever.
// This is mitigation, not proof: whether it carries a full
// 600s chat or 1800s apply in live Chrome remains unproven
// until measured on a real browser (H83-14 stays UNPROVEN).
const WORKER_KEEPALIVE_INTERVAL_MS = 20000;
let workerKeepAliveTimer = null;
let workerKeepAliveHolds = 0;
function acquireWorkerKeepAlive() {
  workerKeepAliveHolds++;
  if (workerKeepAliveTimer === null
      && typeof setInterval === "function") {
    workerKeepAliveTimer = setInterval(() => {
      try {
        const probe = chrome.runtime.getPlatformInfo?.();
        probe?.catch?.(() => {});
      } catch {}
    }, WORKER_KEEPALIVE_INTERVAL_MS);
    // Test runtimes only: never let the keepalive alone hold a
    // host process open. Chrome timers are numbers, no unref.
    workerKeepAliveTimer?.unref?.();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    workerKeepAliveHolds = Math.max(0, workerKeepAliveHolds - 1);
    if (workerKeepAliveHolds === 0
        && workerKeepAliveTimer !== null) {
      if (typeof clearInterval === "function")
        clearInterval(workerKeepAliveTimer);
      workerKeepAliveTimer = null;
    }
  };
}
// Self-update reload gate (cycle 49 E5): once an update has
// applied, the extension reload is pending from that instant,
// but it must never kill site work already in flight -- a
// dispatched chat would lose its worker, port and verdict and
// could be misread as not-dispatched/retryable, inviting a
// resend of a turn that may already have landed. The reload
// therefore waits until pendingSiteWork drains (every queued or
// dispatched op settles with its real verdict), and new site
// work arriving while it is pending is refused before dispatch
// (updateReloadResult below), so the drain is bounded by the
// work already accepted and nothing new is silently killed.
let extensionReloadPending = false;
let extensionReloadTimer = null;
function updateReloadResult(entry) {
  // Proven not dispatched: the refusal happens at enqueue,
  // before any tab lookup, focus or send. Exact why/where/next
  // step: inner stage update-reload, wait for the extension
  // reload to finish, then retry -- never a bare tab failure
  // (reopen-the-tab advice) and never dispatch-unknown.
  // Open-site replies carry no dispatched field (host shape).
  return entry?.kind === "open-site"
    ? { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
        errorStage: "update-reload" }
    : { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
        dispatched: false, errorStage: "update-reload" };
}
function maybeScheduleExtensionReload() {
  if (!extensionReloadPending || extensionReloadTimer !== null
      || pendingSiteWork.size > 0) return;
  // Let the popup render the result, then reload so Chrome picks
  // up the replaced extension files. Sign-ins and the
  // native-host registration are untouched by a reload; open
  // site tabs keep an orphaned content script until reloaded,
  // which tabState names as reload-required/reload-tab. New
  // site work stays refused during this second too: an op
  // accepted here would be killed by the reload it raced.
  extensionReloadTimer = setTimeout(
    () => chrome.runtime.reload(), 1000);
}
// Exact host-death verdict by dispatch state at disconnect:
// queued/pre-dispatch work is proven not dispatched (next step:
// reconnect, then retry); a chat already sent to the tab is
// dispatch-unknown (next step: do not resend, check the tab);
// discovery/open dispatch no turn, so they stay not-dispatched.
// Open-site replies carry no dispatched field (host shape).
function hostDisconnectedResult(entry) {
  const dispatched = entry?.cancelledDispatched
    ?? entry?.dispatched ?? false;
  if (entry?.kind === "op" && entry.op === "chat-turn" && dispatched)
    return { ok: false, error: "BROWSER_TURN_UNCERTAIN",
      dispatched: true, errorStage: "runtime-disposed" };
  if (entry?.kind === "open-site")
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      errorStage: "runtime-disposed" };
  return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
    dispatched: false, errorStage: "runtime-disposed" };
}
function cancelSiteWorkForGeneration(generation) {
  for (const entry of pendingSiteWork) {
    if (entry.generation !== generation || entry.cancelled) continue;
    entry.cancelled = true;
    // Snapshot the dispatch boundary at host death: work sent to
    // the tab before this instant is dispatch-unknown forever,
    // work not yet sent is proven not dispatched.
    entry.cancelledDispatched = entry.dispatched === true;
    // A cancelled op still QUEUED (never started) frees its
    // per-site depth slot at once (cycle 42 H41-3): it will skip
    // at the head and dispatch nothing, so holding depth until
    // every predecessor settles capacity-bricked the next host
    // generation behind only-dead work. A started op keeps its
    // slot until settlement -- its dispatch may still be running
    // in the tab and the next generation must not interleave.
    if (!entry.started) entry.freeQueuedDepth?.();
    entry.cancelResolve?.();
  }
}
const siteWorkCancelled = (entry) => entry?.cancelled === true
  || (entry !== undefined && entry.generation !== liveGeneration);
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
// Exact native-host connect failure (H41-6): Chrome reports why a
// port disconnected only through chrome.runtime.lastError, read
// inside onDisconnect. Host-not-found/forbidden will fail every
// respawn identically, so they stop the reconnect loop at once
// (an explicit popup/startup connect still retries after setup)
// and name the exact setup next step in the popup instead of
// collapsing into a generic reconnect/host-disconnected verdict.
let lastNativeHostError = null;
function classifyNativeHostError() {
  const message = chrome.runtime.lastError?.message || "";
  if (/native messaging host not found/i.test(message))
    return { cause: "extension-not-connected",
      nextAction: "run-existing-browser-setup", fatal: true };
  if (/native messaging host is forbidden|access.*forbidden/i
      .test(message))
    return { cause: "extension-not-connected",
      nextAction: "run-existing-browser-setup", fatal: true };
  return null;
}
function scheduleReconnect() {
  if (reconnectTimer !== null
    || reconnectAttempts >= RECONNECT_MAX_ATTEMPTS
    || lastNativeHostError?.fatal) return;
  const delay = RECONNECT_DELAYS_MS[
    Math.min(reconnectAttempts, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    try { connect(); } catch { scheduleReconnect(); }
  }, delay);
}
function connect(explicit = false) {
  if (explicit) {
    reconnectAttempts = 0;
    lastNativeHostError = null;
  }
  if (port) return port;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const connected = chrome.runtime.connectNative("com.maxrouter.browser");
  port = connected;
  const generation = ++portGenerationSeq;
  liveGeneration = generation;
  connected.onDisconnect.addListener(() => {
    // A stale port disconnecting after a reconnect must not tear
    // down the live replacement or its waiters.
    if (port !== connected) return;
    lastNativeHostError = classifyNativeHostError();
    port = null;
    if (liveGeneration === generation) liveGeneration = 0;
    // Cancel this host's queued site work before it can dispatch
    // into a tab nobody is waiting on (the answer would be
    // dropped and a host retry could duplicate the turn);
    // in-flight work fails by its dispatch state instead.
    cancelSiteWorkForGeneration(generation);
    for (const waiter of popupPending.values())
      waiter.reject(Object.assign(
        new Error("EXISTING_BROWSER_NOT_CONNECTED"), {
          bridgeConnected: false, errorStage: "runtime-disposed",
          cause: lastNativeHostError?.cause ?? "host-disconnected",
          nextAction: lastNativeHostError?.nextAction
            ?? "reconnect-host-then-retry" }));
    popupPending.clear();
    // An apply whose port died may still be running in the host
    // process or may already have replaced files (H10/H63-6):
    // the generic SELF_UPDATE_FAILED rendered as "check failed,
    // try again" and invited a second apply. It answers with
    // the apply-timeout verdict instead (do not click Update
    // again; wait, then reopen). A check answers check-failed.
    for (const waiter of updateWaiters.values())
      waiter({ ok: false, error: waiter.updateType
          === "self-update-apply"
        ? "SELF_UPDATE_APPLY_TIMEOUT"
        : "SELF_UPDATE_CHECK_FAILED" });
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
      // The host answered: the bridge is connected even though
      // this request failed (busy/invalid/failed). Tagging that
      // truth here stops the popup misreporting a live bridge
      // as not-connected; stage/field are closed enums only.
      else waiter.reject(Object.assign(new Error(
        /^[A-Z][A-Z0-9_]{2,63}$/.test(message.error || "")
          ? message.error : "EXISTING_BROWSER_POPUP_FAILED"), {
          bridgeConnected: true, hostReplied: true,
          ...(ERROR_STAGES.has(message.errorStage)
            ? { errorStage: message.errorStage } : {}),
          ...(BRIDGE_FIELDS.has(message.field)
            ? { field: message.field } : {}) }));
      return;
    }
    const updateWaiter = updateWaiters.get(message?.requestId);
    if (updateWaiter) {
      updateWaiters.delete(message.requestId);
      updateWaiter(message);
      return;
    }
    void handle(message, generation);
  });
  return port;
}
function reply(value, generation) {
  // Never create a port here: a reply that lands after the host
  // disconnected would spawn a fresh native host process with no
  // waiter on the other end. Reconnect is scheduleReconnect's job.
  // A reply for a dead generation is also never posted into the
  // replacement host, which never asked for that requestId.
  if (!port) return;
  if (generation !== undefined && generation !== liveGeneration) return;
  try { port.postMessage(value); } catch {}
}
function popupNativeRequest(type) {
  const requestId = `popup-${Date.now().toString(36)}-${++popupSeq}`;
  return new Promise((resolve, reject) => {
    let usedPort = null;
    const timer = setTimeout(() => {
      popupPending.delete(requestId);
      // A disconnect rejects the waiter first, so reaching the
      // 8s deadline means the native port is still open and the
      // host simply did not answer this request in time. That
      // is connected-but-silent, never not-connected: name the
      // exact why/where/next step instead of flattening it.
      const stillConnected = usedPort !== null && port === usedPort;
      reject(Object.assign(
        new Error(stillConnected
          ? "EXISTING_BROWSER_POPUP_TIMEOUT"
          : "EXISTING_BROWSER_NOT_CONNECTED"), {
          bridgeConnected: stillConnected,
          errorStage: stillConnected
            ? "op-deadline" : "runtime-disposed",
          cause: stillConnected
            ? "bridge-reply-timeout" : "host-disconnected",
          nextAction: stillConnected
            ? "refresh-popup-then-restart-browser"
            : "reconnect-host-then-retry" }));
    }, 8000);
    popupPending.set(requestId, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (error) => { clearTimeout(timer); reject(error); }
    });
    try {
      usedPort = connect(true);
      usedPort.postMessage({ type, requestId });
    } catch {
      popupPending.delete(requestId);
      clearTimeout(timer);
      reject(Object.assign(
        new Error("EXISTING_BROWSER_NOT_CONNECTED"), {
          bridgeConnected: false, errorStage: "runtime-disposed",
          cause: "not-connected",
          nextAction: "run-existing-browser-setup" }));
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
  "label", "value", "prompt", "timeoutMs", "freshConversation", "field", "unknown-field", "errorStage", "authState", "quotaGate", "queueDepth", "queueCap", "retainedDepth", "retainedCap", "retainedChars", "retainedCharsCap"]);
const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"]);const AUTH_STATES = new Set(["guest-quota", "quota-limit",  "login-wall", "password-form", "sign-in-control", "sign-in-page",
  "session-expired", "verification-required", "off-origin-redirect"]);
let lastBridgeError = null;
// The exact cause rides with the code: inner errorStage, authState
// and quotaGate are closed enums, threaded through this allowlist
// instead of being dropped between the content script and the
// popup (the popup then showed a bare code with no precise why).
// Closed cause/next map for codes this worker itself generates, so
// the popup last-error names why + the exact next step, not a bare
// code. Content/host codes keep their errorStage/authState/quotaGate.
const BRIDGE_CAUSE_NEXT = {
  BROWSER_TAB_UNAVAILABLE: ["not-connected", "reopen-site-tab"],
  BROWSER_TAB_RELOAD_REQUIRED: ["not-connected", "reload-site-tab-and-retry"],
  BROWSER_UI_TIMEOUT: ["timeout", "wait-then-retry-manually"],
  BROWSER_TURN_UNCERTAIN: ["uncertain-dispatch", "do-not-resend-check-site-tab"],
  BROWSER_RESPONSE_INVALID: ["response-invalid", "reload-extension-and-retry"],
  BROWSER_REQUEST_INVALID: ["invalid-request", "fix-request-and-retry"],
  BROWSER_MAPPING_REQUIRED: ["mapping-missing", "use-isolated-browser-mode-or-wait-for-map"],
  BROWSER_LOGIN_REQUIRED: ["login-required", "sign-in-manually-in-site-tab"],
  EXISTING_BROWSER_TAB_FAILED: ["site-tab-open-failed", "reopen-site-tab"],
  EXISTING_BROWSER_SITE_INVALID: ["invalid-request", "fix-request-and-retry"],
  // Full per-site queue (queue-capacity) and a duplicate requestId
  // naming a run still in flight (op-in-flight) are busy/wait, not
  // a broken bridge; thread drift is handled by dispatch state in
  // noteBridgeError below, never as a bare conflict code.
  BROWSER_SESSION_CAPACITY: ["conversation-busy", "wait-for-current-operation"],
  BROWSER_CONVERSATION_BUSY: ["conversation-busy", "wait-for-current-operation"]
};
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
    // Exact queue bound + live depth on a capacity refusal
    // (H41-3), bounded integers only.
    ...(Number.isInteger(cause?.queueDepth)
        && cause.queueDepth >= 0 && cause.queueDepth <= 10000
      ? { queueDepth: cause.queueDepth } : {}),
    ...(Number.isInteger(cause?.queueCap)
        && cause.queueCap >= 0 && cause.queueCap <= 10000
      ? { queueCap: cause.queueCap } : {}),
    // Retained-chain bound + live retained count/chars on a
    // capacity refusal (H51-5), bounded integers only.
    ...(Number.isInteger(cause?.retainedDepth)
        && cause.retainedDepth >= 0 && cause.retainedDepth <= 10000
      ? { retainedDepth: cause.retainedDepth } : {}),
    ...(Number.isInteger(cause?.retainedCap)
        && cause.retainedCap >= 0 && cause.retainedCap <= 10000
      ? { retainedCap: cause.retainedCap } : {}),
    ...(Number.isInteger(cause?.retainedChars)
        && cause.retainedChars >= 0
        && cause.retainedChars <= 10000000
      ? { retainedChars: cause.retainedChars } : {}),
    ...(Number.isInteger(cause?.retainedCharsCap)
        && cause.retainedCharsCap >= 0
        && cause.retainedCharsCap <= 10000000
      ? { retainedCharsCap: cause.retainedCharsCap } : {}),
    // Unknown dispatch (null) stays unknown in the popup
    // (H41-1): dropping it hid the do-not-resend truth, and
    // only a proven boolean may claim dispatched/not.
    ...(typeof dispatched === "boolean" || dispatched === null
      ? { dispatched } : {}),
    // Host death names its exact cause/next step, not the generic
    // tab-unavailable one: not-dispatched work retries after the
    // host reconnects; a dispatched chat is never resent.
    // Self-update reload pending (E5): proven not dispatched,
    // the exact step is waiting for the reload, never reopening
    // the site tab the generic tab-unavailable advice names.
    ...(cause?.errorStage === "tab-incognito-window"
      ? { cause: "incognito-window",
          nextAction: "open-regular-browser-window" }
    : cause?.errorStage === "update-reload"
      ? { cause: "conversation-busy",
          nextAction: "wait-for-current-operation" }
    : cause?.errorStage === "runtime-disposed"
      // Unknown (null) dispatch is uncertain too (H41-1): only
      // proven not-dispatched (false, or a non-chat command with
      // no stamp) earns reconnect-then-retry.
      ? { cause: dispatched === true || dispatched === null
            ? "uncertain-dispatch" : "host-disconnected",
          nextAction: dispatched === true || dispatched === null
            ? "do-not-resend-check-site-tab"
            : "reconnect-host-then-retry" }
      // Thread drift (conflict-thread-unproven): proven
      // not-dispatched drift may start a new conversation; drift
      // found after the send click means the turn may already be
      // in some thread, so it is never resent.
      : code === "BROWSER_CONVERSATION_CONFLICT"
        ? { cause: "conversation-conflict",
            // Only proven not-dispatched earns a new
            // conversation; unknown (null/absent) may already
            // have landed the turn (H41-1).
            nextAction: dispatched === false
              ? "start-new-conversation"
              : "do-not-resend-check-site-tab" }
      // Exact inner stage beats the generic per-code cause/next
      // (H25-7): a pinned-tab or queue verdict must not render
      // as not-connected/reopen-the-tab or a bare timeout. Only
      // closed monitor cause/next vocabulary is used, and a
      // dispatched/unknown chat is always do-not-resend.
      : cause?.errorStage === "pinned-thread-drift"
          || cause?.errorStage === "pinned-tab-off-origin"
        ? { cause: "identity-drift",
            nextAction: dispatched === false
              ? "start-new-conversation"
              : "do-not-resend-check-site-tab" }
      : cause?.errorStage === "pinned-tab-navigating"
        ? { cause: "identity-drift",
            nextAction: dispatched === false
              ? "wait-then-retry-manually"
              : "do-not-resend-check-site-tab" }
      : cause?.errorStage === "queue-deadline"
          || cause?.errorStage === "queue-capacity"
          || cause?.errorStage === "op-in-flight"
        ? { cause: "conversation-busy",
            nextAction: dispatched === true
                || dispatched === null
              ? "do-not-resend-check-site-tab"
              : "wait-for-current-operation" }
      : cause?.errorStage === "content-script-orphaned"
        ? { cause: "not-connected",
            nextAction: "reload-site-tab-and-retry" }
      : cause?.errorStage === "request-shape"
          || cause?.errorStage === "origin-mismatch"
        ? { cause: "invalid-request",
            nextAction: "fix-request-and-retry" }
      : cause?.errorStage === "mapping-missing"
        ? { cause: "mapping-missing",
            nextAction:
              "use-isolated-browser-mode-or-wait-for-map" }
      : BRIDGE_CAUSE_NEXT[code]
        ? { cause: BRIDGE_CAUSE_NEXT[code][0],
            nextAction: BRIDGE_CAUSE_NEXT[code][1] } : {}),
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
// A tab mid-navigation/redirect has no content script yet
// (document_idle injection has not run on the new document), so
// "no receiver" there is transient loading, never proof the
// script was orphaned by an extension update. status/pendingUrl
// must be read from a FRESH tab snapshot taken after the failed
// send: a snapshot from before it misses a redirect that started
// after the tab reported "complete".
const tabIsNavigating = (tab) => tab?.status === "loading"
  || (typeof tab?.pendingUrl === "string" && tab.pendingUrl.length > 0);
// The navigation target is off-origin (sign-in redirect): the
// exact next step is finishing sign-in in that same tab, not
// waiting for a load that lands where no script may run.
const tabRedirectsOffSite = (tab, siteId) =>
  !tabOnSite(tab, siteId)
  || (typeof tab?.pendingUrl === "string" && tab.pendingUrl.length > 0
    && !tabOnSite({ url: tab.pendingUrl }, siteId));
// Off-origin is not automatically sign-in (H63-2): a pinned/watch
// tab the user navigated to a readable non-auth page (news, a
// search, chrome://newtab) was reported login-required forever,
// and past the grace with no other site tab it bricked the site.
// Classify the effective URL (pendingUrl wins: it is where the
// tab is heading): "on-site", "auth" (a sign-in-shaped host/path,
// waited on in the same tab), "foreign" (readable and provably
// not sign-in: the site tab is simply not open there), or
// "unreadable" (no URL proof either way, so the sign-in wait is
// kept rather than guessed away).
const AUTH_HOSTS = new Set(["accounts.google.com",
  "login.microsoftonline.com", "appleid.apple.com"]);
// Minimal URL split without the URL global: the worker must
// classify identically in every host that loads it, and a missing
// global must never silently degrade foreign/auth/thread proof
// to "unreadable"/null.
function splitTabUrl(raw) {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/
    .exec(raw);
  if (!match) return null;
  const authority = match[2].split("@").at(-1);
  return { protocol: `${match[1].toLowerCase()}:`,
    hostname: authority.split(":")[0].toLowerCase(),
    pathname: match[3] || "/",
    search: match[4] || "", hash: match[5] || "" };
}
const offOriginKind = (tab, siteId) => {
  const raw = typeof tab?.pendingUrl === "string"
      && tab.pendingUrl.length > 0 ? tab.pendingUrl : tab?.url;
  if (typeof raw !== "string" || raw.length === 0) return "unreadable";
  if (tabOnSite({ url: raw }, siteId)) return "on-site";
  const url = splitTabUrl(raw);
  if (!url) {
    // Non-hierarchical readable schemes (chrome://newtab is
    // hierarchical; about:blank, data: are not) are provably not
    // a sign-in redirect; anything else stays unreadable.
    return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)
      ? "foreign" : "unreadable";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "foreign";
  const labels = url.hostname.split(".");
  const segments = url.pathname.toLowerCase().split("/")
    .filter(Boolean);
  if (AUTH_HOSTS.has(url.hostname)
    || labels.some((label) => ["auth", "login", "sso", "oauth",
      "accounts", "signin"].includes(label))
    || segments.some((segment) => ["auth", "login", "sign-in",
      "signin", "sign_in", "oauth", "authorize", "sso"]
      .includes(segment)))
    return "auth";
  return "foreign";
};
// URL conversation identity, mirroring the content script's
// threadIdentity (same markers/reserved/id shape, memory only,
// never stored or reported): which thread the tab URL names, or
// null where the site exposes none in the URL. The EFFECTIVE
// URL decides (H72-2): pendingUrl wins, exactly as in
// offOriginKind, because it is where the tab is heading. Reading
// only tab.url proved the thread the tab was LEAVING: a managed
// tab at the root slowly navigating to the user's personal
// thread (url still root, pendingUrl personal, status loading)
// passed every thread proof and the turn dispatched into that
// navigation, landing in the personal thread.
const THREAD_ID_MARKERS = new Set(["c", "chat", "s",
  "conversation", "thread"]);
const THREAD_ID_RESERVED = new Set(["new", "settings", "login",
  "sign-in", "sign_in", "home", "search", "discover"]);
const tabPendingUrl = (tab) =>
  typeof tab?.pendingUrl === "string" && tab.pendingUrl.length > 0
    ? tab.pendingUrl : null;
function tabThreadIdentity(tab) {
  const raw = tabPendingUrl(tab) ?? tab?.url;
  const url = typeof raw === "string" ? splitTabUrl(raw) : null;
  if (!url) return null;
  const fromSegments = (segments) => {
    for (let i = 0; i + 1 < segments.length; i++) {
      if (!THREAD_ID_MARKERS.has(segments[i].toLowerCase()))
        continue;
      const id = segments[i + 1];
      if (/^[A-Za-z0-9_-]{6,128}$/.test(id)
        && !THREAD_ID_RESERVED.has(id.toLowerCase()))
        return `${segments[i].toLowerCase()}/${id}`;
    }
    return null;
  };
  const fromPath = fromSegments(
    url.pathname.split("/").filter(Boolean));
  if (fromPath) return fromPath;
  for (const pair of url.search.replace(/^\?/, "").split("&")) {
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (["conversationId", "conversation_id", "chatId",
      "chat_id", "threadId", "thread_id"].includes(key)
      && /^[A-Za-z0-9_-]{6,128}$/.test(value)
      && !THREAD_ID_RESERVED.has(value.toLowerCase()))
      return `${key}=${value}`;
  }
  return fromSegments(
    url.hash.replace(/^#\/?/, "").split("/").filter(Boolean));
}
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
  // unreadable. An auth-shaped or unreadable URL is the same tab
  // mid-sign-in, never "not-open" and never a reason to create a
  // duplicate tab. A readable non-auth page is provably not
  // sign-in (H63-2): the site is not open in that tab, and
  // reporting login-required there sent the user to sign in on a
  // page that could never complete it.
  if (!tabOnSite(tab, siteId)) {
    if (offOriginKind(tab, siteId) === "foreign")
      return { tabId: tab.id, windowId: tab.windowId,
        origin: SITES[siteId].origin, state: "not-open",
        session: "browser-managed", guidance: "open-tab" };
    return { tabId: tab.id, windowId: tab.windowId,
      origin: SITES[siteId].origin, state: "login-required",
      authState: "off-origin-redirect",
      session: "browser-managed", guidance: "manual-sign-in" };
  }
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
      "rate-limited", "site-error", "loading", "unknown"]
      .includes(result?.state))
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
    if (isNoReceiverError(error)) {
      // Classify from a fresh snapshot, never the pre-probe one:
      // the probe itself can take up to TAB_STATE_TIMEOUT_MS, and
      // a redirect starting in that window (or a load finishing
      // in it) makes the old status lie in both directions.
      const fresh = await tabById(tab.id);
      if (!fresh) {
        // Closed during the probe: reopening is the next step,
        // reloading a gone tab is impossible advice.
        state = "not-open";
        guidance = "open-tab";
      } else if (tabRedirectsOffSite(fresh, siteId)) {
        // Same H63-2 split on the fresh snapshot: a readable
        // non-auth target is not a sign-in redirect.
        if (offOriginKind(fresh, siteId) === "foreign") {
          state = "not-open";
          guidance = "open-tab";
        } else {
          state = "login-required";
          authState = "off-origin-redirect";
        }
      } else if (tabIsNavigating(fresh)) {
        // Still loading/redirecting on-site: no receiver is
        // expected until document_idle injection runs. The host
        // gate waits on "loading" and re-polls; telling the user
        // to reload a tab that is already loading is wrong.
        state = "loading";
      } else {
        // No receiver in a finished-loading on-site tab: the
        // content script was orphaned by an extension
        // update/reload (or the tab predates the extension).
        // Reloading that one tab re-injects the current script.
        state = "reload-required";
        guidance = "reload-tab";
      }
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
//
// Proven thread (establishedThreads, H63-1): tab identity alone
// never proved the THREAD. The user can navigate MaxRouter's own
// tab to their personal thread (same origin, same tab id) between
// turns, and the next continuation/discovery then dispatched into
// that foreign thread, because only the content script's in-op
// drift guard existed and its baseline was the foreign thread.
// After every successful chat the worker therefore records, in
// memory only, the tab id plus the URL thread identity the tab
// landed on. A non-fresh op whose pinned tab no longer shows that
// exact identity (different thread, root, off-origin, closed, or
// replaced) refuses proven-not-dispatched at pinned-thread-drift
// / pinned-tab-off-origin instead of dispatching; navigating back
// to the proven thread resumes it, and a fresh conversation
// replaces the tab. The record is never reported or persisted.
//
// Before any success there is no proven thread, and a thread
// identity already visible in the managed tab is therefore
// unproven (H67-1): the user may have navigated MaxRouter's tab
// to their personal thread after Connect opened it at the site
// root, or the site restored their last thread there. A non-fresh
// chat refuses proven-not-dispatched at pinned-thread-drift (its
// only-new-turn must not land in that thread, and replacing the
// tab would silently lose the history it claims to continue); a
// fresh turn or discovery replaces the tab instead of clicking
// New Chat / the model picker inside the unproven thread. An
// uncertain dispatched turn never creates that proof either
// (H69-1): a fresh/root turn whose tab landed on some thread may
// have landed on the user's personal thread (navigated there
// mid-turn) just as easily as on the new managed thread, and the
// two are indistinguishable from the URL alone, so the landed
// identity is recorded only when it is exactly the identity the
// turn was dispatched into and that identity was already proven.
// Otherwise nothing is blessed: the next non-fresh chat refuses
// proven-not-dispatched at pinned-thread-drift and a fresh turn
// or discovery replaces the tab. Symmetrically, a turn
// whose tab landed on a different thread than the one it was
// dispatched into never blesses that landed thread (H67-2): the
// prior record stands, so navigating back resumes it and staying
// on the foreign thread keeps refusing.
const PIN_OFF_ORIGIN_GRACE_MS = 5 * 60 * 1000;
const pinnedTabs = new Map();
const pinnedOffOriginSince = new Map();
const watchTabs = new Map();
const watchOffOriginSince = new Map();
const establishedThreads = new Map();
function dropPin(siteId) {
  pinnedTabs.delete(siteId);
  pinnedOffOriginSince.delete(siteId);
}
// Proven-not-dispatched drift refusal: exact why (the visible
// thread is not the proven one) and next step ride the closed
// stage; the host/monitor map it to reopen-the-proven-thread or
// start-a-new-conversation, never a resend.
const pinnedDriftResult = (errorStage) => ({ ok: false,
  error: "BROWSER_CONVERSATION_CONFLICT", dispatched: false,
  errorStage });
function pinTab(siteId, tabId) {
  pinnedTabs.set(siteId, tabId);
  pinnedOffOriginSince.delete(siteId);
  // A managed tab supersedes any sign-in watch for the site.
  watchTabs.delete(siteId);
  watchOffOriginSince.delete(siteId);
}
// Bounded Chrome API await (H41-7): a tabs/windows call that
// never settles wedged the per-site queue forever (the caller
// expired, but the queue tail and every later op hung behind
// it). Every such await races a bound; on expiry the op fails
// proven-not-dispatched at tab-open and the queue advances.
// Chrome offers no cancellation, so a late create is closed by
// createSiteTab below; a late focus/update is the residual.
function boundedChromeCall(call, timeoutMs) {
  let timer = null;
  return Promise.race([
    Promise.resolve().then(call),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("chrome-api-timeout")), timeoutMs);
    })
  ]).finally(() => { if (timer) clearTimeout(timer); });
}
async function tabById(tabId) {
  if (tabId === undefined) return null;
  try {
    const tab = await boundedChromeCall(
      () => chrome.tabs.get(tabId), 3000);
    if (tab) return tab;
  } catch {}
  return null;
}
// Incognito is never a MaxRouter surface (H83-9): the manifest
// declares incognito "not_allowed", and this worker still fails
// closed if an incognito tab/window is ever visible to it (a
// spanning install from before that declaration, or a browser
// that surfaces one anyway). A site tab opened or focused in an
// incognito window signs in as a guest/foreign session and its
// history evaporates when the window closes, so incognito tabs
// are never adopted, watched, focused or dispatched into, and a
// new managed tab is created only in a regular window. When no
// regular window exists the refusal is proven-not-dispatched at
// tab-incognito-window (monitor: incognito-window, next step
// open-regular-browser-window), never a silent incognito tab.
const isIncognitoTab = (tab) => tab?.incognito === true;
const isRegularWindow = (win) => Boolean(win)
  && win.incognito !== true
  && (win.type === undefined || win.type === "normal");
function incognitoWindowError(entry) {
  if (entry) entry.failureStage = "tab-incognito-window";
  const error = new Error("no regular browser window");
  error.errorStage = "tab-incognito-window";
  return error;
}
async function regularWindowId() {
  try {
    const focused = await boundedChromeCall(
      () => chrome.windows.getLastFocused(
        { windowTypes: ["normal"] }), 3000);
    if (isRegularWindow(focused)) return focused.id;
  } catch {}
  try {
    const windows = await boundedChromeCall(
      () => chrome.windows.getAll({ windowTypes: ["normal"] }),
      3000);
    const regular = (windows || []).find(isRegularWindow);
    if (regular) return regular.id;
  } catch {}
  return null;
}
// Create MaxRouter's own site tab in a regular window only, and
// verify the created tab is not incognito before it can be
// pinned, focused or dispatched into.
// H85-7: a tab created for a routine op is created INACTIVE.
// Creating it active (and then focusing its window) stole OS
// focus from whatever the user was doing on every discovery/
// chat, and the content fill then parked their keystrokes in
// the site composer. Only explicit Connect (open-site, manual
// sign-in) activates its tab; ops run in the background tab.
async function createSiteTab(url, entry, activate = false) {
  const windowId = await regularWindowId();
  if (windowId === null || windowId === undefined)
    throw incognitoWindowError(entry);
  let createTimedOut = false;
  const createPromise = Promise.resolve()
    // Inactive (H85-7): creating MaxRouter's tab must not steal
    // the user's visible tab/OS focus. Connect (open-site) and
    // the sign-in gate focus explicitly where a human must act;
    // discovery/chat dispatch in the background tab.
    .then(() => chrome.tabs.create(
      { url, active: activate === true, windowId }));
  // A create that lands after its bound is provably our tab and
  // nobody pinned it: close it instead of orphaning a duplicate
  // site tab the next op cannot see (H41-7 late side effect).
  createPromise.then((late) => {
    if (createTimedOut && late?.id !== undefined)
      boundedChromeCall(() => chrome.tabs.remove(late.id), 3000)
        .catch(() => {});
  }, () => {});
  let created;
  try {
    created = await boundedChromeCall(() => createPromise, 15000);
  } catch (error) {
    createTimedOut = true;
    throw error;
  }
  if (isIncognitoTab(created)) {
    // Provably our just-created tab; close it rather than leave
    // a guest session for the user to sign into by mistake.
    try {
      await boundedChromeCall(
        () => chrome.tabs.remove(created.id), 3000);
    } catch {}
    throw incognitoWindowError(entry);
  }
  return created;
}
// Prefer the tab the user is looking at: active tab of the focused
// window, then any active tab, then most recently used. Used only
// to choose which existing tab Connect focuses for manual
// sign-in and which tab read-only state reports; never to pick a
// dispatch target.
async function preferredTab(allTabs) {
  const tabs = allTabs.filter((tab) => !isIncognitoTab(tab));
  try {
    const focused = await boundedChromeCall(
      () => chrome.windows.getLastFocused(), 3000);
    const inFocused = isRegularWindow(focused)
      && tabs.find((tab) => tab.active && tab.windowId === focused?.id);
    if (inFocused) return inFocused;
  } catch {}
  return tabs.find((tab) => tab.active)
    || [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]
    || null;
}
async function existingSiteTab(siteId) {
  // No url match pattern (H15): `${origin}/*` misses a site tab
  // at the bare origin with only a query/hash (`https://duck.ai?x`,
  // `https://duck.ai#x`), so Connect created a duplicate tab
  // beside the signed-in one. The tabs permission already
  // exposes tab URLs to this worker; filter immediately to this
  // site only and report nothing else.
  const tabs = await boundedChromeCall(
    () => chrome.tabs.query({}), 5000);
  return preferredTab((tabs || [])
    .filter((tab) => tabOnSite(tab, siteId)));
}
// The managed tab, or null. An auth-shaped/unreadable off-origin
// managed tab inside its sign-in grace is still the managed tab,
// so sign-in waits in that same tab and no duplicate is created.
// Past the grace the pin is dropped rather than moved, whether
// or not another on-origin tab exists (H63-2: requiring another
// tab made the off-origin pin a permanent login brick when the
// user had navigated MaxRouter's only tab away for good).
// Adopting another tab would dispatch into a thread MaxRouter
// did not open, so the next fresh/discovery op creates a fresh
// managed tab; a proven thread record survives the drop (marked
// abandoned) so a continuation still refuses instead of landing
// its only-new-turn in that fresh empty thread. A readable
// foreign page is provably not sign-in, so with no proven thread
// the pin drops immediately; with one, the pin is kept so
// navigating back to the proven thread can resume it and runOp
// can refuse precisely at pinned-tab-off-origin.
async function managedTab(siteId) {
  const pinned = await tabById(pinnedTabs.get(siteId));
  if (!pinned || isIncognitoTab(pinned)) {
    // An incognito pin (created before the not_allowed manifest)
    // is dropped, never dispatched into; a proven-thread record
    // survives so a continuation refuses at pinned-thread-drift
    // instead of landing in a fresh empty thread.
    dropPin(siteId);
    return null;
  }
  if (tabOnSite(pinned, siteId)) {
    pinnedOffOriginSince.delete(siteId);
    return pinned;
  }
  if (offOriginKind(pinned, siteId) === "foreign") {
    if (!establishedThreads.has(siteId)) {
      dropPin(siteId);
      return null;
    }
    return pinned;
  }
  const since = pinnedOffOriginSince.get(siteId);
  if (since === undefined) {
    pinnedOffOriginSince.set(siteId, Date.now());
    return pinned;
  }
  if (Date.now() - since < PIN_OFF_ORIGIN_GRACE_MS) return pinned;
  const established = establishedThreads.get(siteId);
  if (established && established.tabId === pinned.id)
    established.abandoned = true;
  dropPin(siteId);
  return null;
}
// The sign-in watch tab, or null. An auth-shaped/unreadable
// off-origin watch inside the grace is still watched
// (Continue-with-Google redirect); a readable foreign page drops
// immediately (provably not sign-in, H63-2), and past the grace
// the watch drops whether or not a healthy tab exists, so
// state/connect move on instead of bricking on a tab the user
// navigated away for good. Dropping a watch never pins or adopts
// any other tab.
async function liveWatchTab(siteId) {
  const watch = await tabById(watchTabs.get(siteId));
  if (!watch || isIncognitoTab(watch)) {
    watchTabs.delete(siteId);
    watchOffOriginSince.delete(siteId);
    return null;
  }
  if (tabOnSite(watch, siteId)) {
    watchOffOriginSince.delete(siteId);
    return watch;
  }
  if (offOriginKind(watch, siteId) === "foreign") {
    watchTabs.delete(siteId);
    watchOffOriginSince.delete(siteId);
    return null;
  }
  const since = watchOffOriginSince.get(siteId);
  if (since === undefined) {
    watchOffOriginSince.set(siteId, Date.now());
    return watch;
  }
  if (Date.now() - since < PIN_OFF_ORIGIN_GRACE_MS) return watch;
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
// Focus is reserved for explicit human-action surfaces:
// Connect/open-site (manual sign-in) and a sign-in redirect the
// human must clear. Routine ops never call this (H85-7).
async function focusTab(tab) {
  if (isIncognitoTab(tab)) throw incognitoWindowError(null);
  await boundedChromeCall(
    () => chrome.windows.update(tab.windowId, { focused: true }),
    5000);
  await boundedChromeCall(
    () => chrome.tabs.update(tab.id, { active: true }), 5000);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Bounded wait for a (possibly just-created) tab to finish loading so
// the content script is present before the op is forwarded.
async function waitTabLoaded(tabId, timeoutMs) {
  const deadline = Date.now() + Math.min(timeoutMs, 30000);
  for (;;) {
    let tab;
    try {
      tab = await boundedChromeCall(
        () => chrome.tabs.get(tabId), 3000);
    } catch { return null; }
    // "complete" with a pendingUrl is a tab already leaving for
    // its next document (H72-2): the load that matters is the
    // pending one, so it is not loaded yet. A merely-loading tab
    // with no pending target keeps the old bounded behaviour.
    if (tab.status === "complete" && !tabPendingUrl(tab)) return tab;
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
  if (UNSUPPORTED_SITES.has(message.siteId))
    return { unsupported: true, siteId: message.siteId, op,
      errorStage: unsupportedStage(message.siteId, op) };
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
  // Closed boolean: a fresh-thread rollover order for this turn.
  if (message.freshConversation !== undefined
    && typeof message.freshConversation !== "boolean")
    return { invalidField: "freshConversation" };
  return { op, siteId: message.siteId, model, prompt,
    ...(message.freshConversation === true
      ? { freshConversation: true } : {}),
    timeoutMs: message.timeoutMs ?? 180000 };
}
function validateOpResult(result, op) {
  const dispatched = op === "chat-turn";
  if (!result || typeof result !== "object" || Array.isArray(result))
    return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched,
      errorStage: "reply-shape", field: "unknown-field" };
  if (result.ok === true && op === "discover-models") {
    if (!Array.isArray(result.models) || !result.models.length
      || result.models.length > MAX_MODELS)
      return { ok: false, error: "BROWSER_RESPONSE_INVALID",
        dispatched: false, errorStage: "reply-shape", field: "models" };
    const models = result.models.map((model) => ({
      label: cleanShort(model?.label), value: cleanShort(model?.value)
    }));
    if (models.some((model) => !model.label || !model.value
      || model.label.length > 200 || model.value.length > 200))
      return { ok: false, error: "BROWSER_RESPONSE_INVALID",
        dispatched: false, errorStage: "reply-shape", field: "models" };
    return { ok: true, models };
  }
  if (result.ok === true && op === "chat-turn") {
    // Exact field (H25-10): a stale content reply with a good
    // answer but no dispatch stamp named "text", sending the
    // diagnosis to the answer instead of the missing stamp.
    if (typeof result.text !== "string" || !result.text.trim()
      || result.text.length > MAX_TEXT_CHARS)
      return { ok: false, error: "BROWSER_TURN_UNCERTAIN",
        dispatched: true, errorStage: "reply-shape", field: "text" };
    if (result.dispatched !== true)
      return { ok: false, error: "BROWSER_TURN_UNCERTAIN",
        dispatched: true, errorStage: "reply-shape",
        field: "dispatched" };
    return { ok: true, text: result.text, dispatched: true };
  }
  if (result.ok === false
    && (/^BROWSER_[A-Z][A-Z0-9_]{2,63}$/.test(result.error || "")
      || result.error === "EXISTING_BROWSER_SITE_UNSUPPORTED")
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
  // Name the exact incoherent field instead of flattening every
  // stale/malformed failure reply to "error" (H25-10).
  return { ok: false, error: "BROWSER_RESPONSE_INVALID", dispatched,
    errorStage: "reply-shape",
    field: typeof result.ok !== "boolean" ? "ok"
      : result.ok === false
          && typeof result.dispatched !== "boolean"
        ? "dispatched"
        : BRIDGE_FIELDS.has(result.field) ? result.field : "error" };
}
async function runOp(command, entry) {
  // The deadline starts when the op is queued, not when it reaches
  // the head of the per-site queue: an op that waited past its
  // deadline (the host has already given up on it) is dropped
  // before dispatch, never sent late into the tab. The margin is
  // 250ms, not 1000ms: timeoutMs:1000 is a legal minimum op, and
  // a 1000ms margin dropped every such op before dispatch. The
  // same pre-side-effect checks apply when the host disconnected
  // while this op waited: no tab is created, focused or pinned
  // for a dead host, and nothing is dispatched after its death.
  const remainingMs = () => command.deadlineAt - Date.now();
  const dropped = () => ({ ok: false,
    error: "BROWSER_UI_TIMEOUT", dispatched: false,
    errorStage: "queue-deadline", field: "timeoutMs" });
  const cancelled = () => siteWorkCancelled(entry);
  if (cancelled()) return hostDisconnectedResult(entry);
  if (remainingMs() < 250) return dropped();
  let tab;
  const fresh = command.freshConversation === true;
  const established = establishedThreads.get(command.siteId);
  // A tab that must be replaced before dispatch (fresh turn on a
  // foreign thread/page): drop the pin, never click or dispatch
  // in the foreign view, and create MaxRouter's own tab instead.
  const replaceTab = async () => {
    dropPin(command.siteId);
    const created = await createSiteTab(
      SITES[command.siteId].url, entry);
    pinTab(command.siteId, created.id);
    return created;
  };
  // Thread identity visible in the dispatch tab at the last proof
  // before the send; the landed identity after the turn is judged
  // against it (H67-2), never blessed on its own.
  let preDispatchIdentity = null;
  // An uncertain dispatched chat (timeout, closed port, content
  // failure after the send click) may already have landed, so its
  // verdict stays dispatched/do-not-resend; but the thread the tab
  // landed on is NOT thereby proven MaxRouter's (H69-1). A
  // fresh/root turn dispatched with no proven identity whose tab
  // now shows a thread may have been navigated to the user's
  // personal thread mid-turn, and recording that landed identity
  // as continuable let a later turn dispatch straight into it.
  // The landed identity is therefore recorded only when it is
  // exactly the identity this turn was dispatched into
  // (preDispatchIdentity, which classification/last-proof already
  // matched against the established record) -- a positively
  // proven managed thread. Every other landing (fresh/root, a
  // different thread, a content-proven drift verdict) records
  // nothing and keeps any prior record, so the unproven thread
  // stays refused at pinned-thread-drift (proven not-dispatched,
  // next step: start a new conversation) and navigating back to
  // a prior proven thread still resumes it.
  const recordUncertainThread = async (result) => {
    if (command.op !== "chat-turn" || result.ok !== false
      || result.dispatched !== true
      || result.errorStage === "conflict-thread-unproven")
      return;
    if (preDispatchIdentity === null) return;
    const landedTab = await tabById(tab.id);
    if (!landedTab || !tabOnSite(landedTab, command.siteId)) return;
    const landed = tabThreadIdentity(landedTab);
    if (landed === null || landed !== preDispatchIdentity) return;
    const prior = establishedThreads.get(command.siteId);
    establishedThreads.set(command.siteId, { tabId: tab.id,
      identity: landed, abandoned: false,
      proven: prior?.identity === landed
        && prior.proven === true });
  };
  try {
    // Dispatch target is the managed tab only; an unmanaged user
    // tab is never adopted, however focused it is.
    tab = await managedTab(command.siteId);
    if (cancelled()) return hostDisconnectedResult(entry);
    if (remainingMs() < 250) return dropped();
    if (!tab && established && !fresh) {
      // The proven thread's tab is closed or was abandoned
      // off-origin past the grace (H63-1/H63-2): creating a fresh
      // tab here would land a continuation's only-new-turn (or a
      // discovery picker) in an empty/foreign thread and silently
      // lose the proven history. Refuse proven-not-dispatched;
      // reopening the proven thread resumes, a fresh conversation
      // recovers in a new tab.
      return pinnedDriftResult(established.abandoned
        ? "pinned-tab-off-origin" : "pinned-thread-drift");
    }
    if (!tab) {
      // Create only when absent, in the existing browser window.
      // Expiry/cancellation were re-checked immediately above, so
      // an op that expired in the queue never creates a tab; if
      // either lands during creation itself the tab is still
      // pinned (it is MaxRouter's own tab; leaving it unpinned
      // would orphan it and duplicate on the next op), then the
      // checks below stop any dispatch.
      tab = await createSiteTab(SITES[command.siteId].url, entry);
      pinTab(command.siteId, tab.id);
      if (cancelled()) return hostDisconnectedResult(entry);
      if (remainingMs() < 250) return dropped();
    } else if (!tabOnSite(tab, command.siteId)) {
      if (offOriginKind(tab, command.siteId) === "foreign") {
        // Readable non-auth page (H63-2): not sign-in, never the
        // login gate. A continuation/discovery with a proven
        // thread refuses precisely and keeps the pin so navigating
        // back resumes; a fresh turn replaces the tab outright.
        // (No proven thread: managedTab already dropped the pin
        // and a fresh tab was created above.)
        if (!fresh)
          return pinnedDriftResult("pinned-tab-off-origin");
        tab = await replaceTab();
        if (cancelled()) return hostDisconnectedResult(entry);
        if (remainingMs() < 250) return dropped();
      } else {
        // Pinned tab is mid-sign-in off-origin: proven not
        // dispatched, so the host waits in that same tab and
        // resumes exactly once.
        if (!cancelled() && remainingMs() >= 250)
          await focusTab(tab).catch(() => {});
        if (cancelled()) return hostDisconnectedResult(entry);
        if (remainingMs() < 250) return dropped();
        return { ok: false, error: "BROWSER_LOGIN_REQUIRED",
          dispatched: false, authState: "off-origin-redirect",
          errorStage: "gate-login" };
      }
    } else {
      const identity = tabThreadIdentity(tab);
      if (established) {
        // On-site pinned tab (H63-1): the visible thread must
        // still be the proven one. Identity equality is the proof
        // (the same thread reopened in a replacement tab also
        // proves); any mismatch -- personal thread, root/new-chat,
        // another tab with no identity -- is drift. A fresh turn
        // replaces a foreign-thread tab instead of clicking New
        // Chat inside the user's thread; at the root (no identity)
        // the content rollover itself proves the fresh empty
        // thread. An unproven record (an uncertain turn's landed
        // thread) is judged the same way: only that exact thread
        // may be continued or discovered in.
        const proven = identity === established.identity
          && (identity !== null || tab.id === established.tabId);
        if (proven) {
          established.tabId = tab.id;
          established.abandoned = false;
        } else if (!fresh) {
          return pinnedDriftResult("pinned-thread-drift");
        } else if (identity !== null) {
          tab = await replaceTab();
          if (cancelled()) return hostDisconnectedResult(entry);
          if (remainingMs() < 250) return dropped();
        }
      } else if (identity !== null) {
        // Pre-establishment unproven thread (H67-1): no MaxRouter
        // turn has proven a thread for this site, yet the managed
        // tab already shows one -- the user navigated it to their
        // personal thread after Connect opened it at the root, or
        // the site restored their last thread there. Dispatching
        // would land the turn (or the discovery picker) in that
        // thread. A non-fresh chat refuses proven-not-dispatched
        // at pinned-thread-drift: replacing the tab would dispatch
        // its only-new-turn into an empty thread and silently lose
        // the history it claims to continue, so the exact next
        // step is starting a new conversation. A fresh turn or
        // discovery replaces the tab instead of clicking inside
        // the unproven thread, exactly as for a proven drift.
        if (command.op === "chat-turn" && !fresh)
          return pinnedDriftResult("pinned-thread-drift");
        tab = await replaceTab();
        if (cancelled()) return hostDisconnectedResult(entry);
        if (remainingMs() < 250) return dropped();
      }
    }
    if (cancelled()) return hostDisconnectedResult(entry);
    if (remainingMs() < 250) return dropped();
    // No focus steal per op (H85-7): discovery/chat dispatch in
    // the managed tab as it is, background or foreground, so a
    // turn never yanks OS focus/keystrokes from whatever the
    // user is doing. Focus remains only where a human must act:
    // Connect (open-site) and the sign-in gate above.
    tab = await waitTabLoaded(tab.id, remainingMs());
  } catch (caught) {
    if (cancelled()) return hostDisconnectedResult(entry);
    // Tab lookup/creation failed before the op message was
    // sent: proven not dispatched. Reporting it as unknown made
    // the host quarantine a turn that never reached the tab. The
    // incognito-window refusal keeps its exact stage so the
    // monitor names open-a-regular-window, not a generic reopen.
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false,
      errorStage: caught?.errorStage === "tab-incognito-window"
        ? "tab-incognito-window" : "tab-open" };
  }
  if (!tab)
    return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
      dispatched: false, errorStage: "tab-open" };
  // waitTabLoaded returns a still-loading tab when its bounded
  // wait expires, and a tab can also start redirecting after it
  // reported "complete". Either way the first send can meet no
  // receiver while nothing is orphaned: the new document simply
  // has no document_idle content script yet. That send provably
  // dispatched nothing (no listener existed), so waiting for the
  // load and sending once more cannot duplicate a turn. Only a
  // finished-loading on-site tab with still no receiver is the
  // orphaned-script case whose next step is reloading that tab.
  let settled = Promise.resolve();
  // Attempt bound is a backstop only (H25-5): each load wait is
  // capped at 30s, so 4 attempts reported UI_TIMEOUT with most
  // of a long op budget still unspent. The real bound is the op
  // deadline re-checked every attempt; 40 waits cover the full
  // 600s maximum budget at the 30s cap with room to spare.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (cancelled()) return hostDisconnectedResult(entry);
    if (remainingMs() < 250) return dropped();
    if (tabRedirectsOffSite(tab, command.siteId)) {
      // A redirect that began during the load wait gets the same
      // H63-2 split as the initial classification: readable
      // foreign is never the login gate. Nothing was sent yet, so
      // every verdict here is proven not-dispatched; dropping the
      // pin (fresh/no proven thread) lets the next op open a
      // fresh managed tab instead of bricking on this one.
      if (offOriginKind(tab, command.siteId) === "foreign") {
        if (established && !fresh)
          return pinnedDriftResult("pinned-tab-off-origin");
        dropPin(command.siteId);
        return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
          dispatched: false, errorStage: "pinned-tab-off-origin" };
      }
      if (!cancelled() && remainingMs() >= 250)
        await focusTab(tab).catch(() => {});
      if (cancelled()) return hostDisconnectedResult(entry);
      if (remainingMs() < 250) return dropped();
      return { ok: false, error: "BROWSER_LOGIN_REQUIRED",
        dispatched: false, authState: "off-origin-redirect",
        errorStage: "gate-login" };
    }
    if (tabOnSite(tab, command.siteId)) {
      // Last proof before the send (H63-1/H67-1): the tab may have
      // been switched to a foreign thread during the load wait,
      // after the initial classification passed, or a just-created
      // tab may have been redirected by the site onto an existing
      // thread. Nothing was sent yet, so every refusal here is
      // proven not-dispatched at pinned-thread-drift; a fresh turn
      // or discovery retry then replaces that tab at
      // classification instead of clicking inside the thread.
      const identity = tabThreadIdentity(tab);
      preDispatchIdentity = identity;
      if (established) {
        const proven = identity === established.identity
          && (identity !== null || tab.id === established.tabId);
        if (!proven && (!fresh || identity !== null))
          return pinnedDriftResult("pinned-thread-drift");
      } else if (identity !== null) {
        // No established thread, yet the dispatch tab shows one:
        // unproven (an uncertain landing never establishes it,
        // H69-1), never dispatched into.
        return pinnedDriftResult("pinned-thread-drift");
      }
    }
    if (tabPendingUrl(tab)) {
      // The thread proof above judged the pending target and it
      // passed (root, or exactly the proven thread), but the tab
      // is still leaving its current document (H72-2): sending
      // now could click in the document being replaced or land
      // in the next one before its identity settles. Wait for
      // that navigation within the attempt bound and re-prove;
      // still navigating after it refuses proven-not-dispatched
      // at pinned-tab-navigating (monitor: identity-drift, wait
      // for the tab to finish loading, then retry deliberately;
      // never a resend, nothing was sent). This bound stays
      // short by design: a tab leaving its document is a drift
      // refusal to retry deliberately, unlike a merely-loading
      // tab below, which waits out the op budget (H25-5).
      if (attempt < 3 && remainingMs() >= 250) {
        const loaded = await waitTabLoaded(tab.id, remainingMs());
        if (!loaded)
          return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
            dispatched: false, errorStage: "tab-open" };
        tab = loaded;
        continue;
      }
      return { ok: false, error: "BROWSER_TAB_UNAVAILABLE",
        dispatched: false, errorStage: "pinned-tab-navigating" };
    }
    // Content version gate (H41-4): a tab left open across an
    // extension update keeps the OLD content script, whose
    // dispatched:false stamps predate current dispatch-truth
    // fixes and must not be trusted with a turn. Probe the
    // read-only state channel first; a proven version mismatch
    // (or an "unknown" version) refuses proven-not-dispatched
    // at content-script-orphaned, next step reload that tab.
    // A probe that cannot answer (no receiver, hung renderer)
    // falls through to the op send, whose existing verdicts
    // name those cases exactly; a reply with no version field
    // is unproven, not proven stale, and also falls through.
    try {
      const probe = await sendTabMessage(tab.id,
        { type: "maxrouter-state" },
        Math.min(TAB_STATE_TIMEOUT_MS, remainingMs()));
      const ownVersion = chrome.runtime.getManifest?.().version;
      if (probe && typeof probe === "object"
        && typeof ownVersion === "string"
        && /^\d+\.\d+$/.test(ownVersion)
        && typeof probe.extensionVersion === "string"
        && probe.extensionVersion !== ownVersion)
        return { result: { ok: false,
          error: "BROWSER_TAB_RELOAD_REQUIRED",
          dispatched: false,
          errorStage: "content-script-orphaned" }, settled };
    } catch {}
    if (cancelled()) return hostDisconnectedResult(entry);
    if (remainingMs() < 250) return dropped();
    // Re-prove identity after the version probe (H41-4/H67-1): the
    // probe await is a window where the tab can switch threads
    // after the last-proof above; sending then would dispatch
    // into a foreign thread. Nothing was sent yet.
    try {
      const now = await chrome.tabs.get(tab.id);
      if (now && tabOnSite(now, command.siteId)) {
        const identity = tabThreadIdentity(now);
        if (identity !== preDispatchIdentity
          && !(fresh && preDispatchIdentity === null
            && identity === null))
          return pinnedDriftResult("pinned-thread-drift");
        tab = now;
      }
    } catch {}
    if (cancelled()) return hostDisconnectedResult(entry);
    if (remainingMs() < 250) return dropped();
    const message = { type: "maxrouter-op", op: command.op,
      siteId: command.siteId, model: command.model,
      prompt: command.prompt,
      ...(command.freshConversation === true
        ? { freshConversation: true } : {}),
      timeoutMs: remainingMs() };
    // The content script bounds itself by timeoutMs; the grace
    // period only covers message delivery. A chat that outlives
    // both is uncertain and must never be resent.
    let timer = null;
    // The reply may time out while the content op is still
    // running in the tab; `settled` lets the per-site queue hold
    // until the tab op actually finishes (bounded), so the next
    // turn never interleaves with a dispatch still in flight.
    // Dispatch boundary: from this send on, a host disconnect
    // can only fail the op dispatch-unknown, never not-dispatched
    // (a proven no-receiver rejection below resets the flag).
    if (entry) {
      entry.dispatched = true;
      entry.failureStage = "tab-message";
    }
    let opPromise;
    try {
      opPromise = chrome.tabs.sendMessage(tab.id, message);
    } catch {
      // A synchronous throw is argument validation inside the
      // worker: the message never left it, so not-dispatched is
      // proven (unlike an async rejection below, which is not).
      if (entry) entry.dispatched = false;
      return { result: { ok: false,
        error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
        errorStage: "tab-message" }, settled };
    }
    // Settlement cap is the REMAINING budget (the same bound sent
    // to the tab) plus grace, never the full command.timeoutMs
    // re-armed at dispatch: an op that queued most of its budget
    // must not hold the per-site queue far past its deadline
    // (A17), starving every op queued behind it into expiry.
    settled = Promise.race([
      opPromise.then(() => {}, () => {}),
      sleep(Math.max(0, message.timeoutMs) + 60000)
    ]);
    try {
      const result = await Promise.race([
        opPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("op-timeout")),
            remainingMs() + 4000);
        })
      ]);
      const validated = validateOpResult(result, command.op);
      if (validated.ok === true && command.op === "chat-turn") {
        // Record the proven thread (H63-1) from a fresh snapshot:
        // the site may have assigned the thread URL during the
        // turn. Only a proven success records it -- an uncertain
        // or drifted dispatch must never bless whatever thread
        // the tab happens to show afterwards. The landed identity
        // is judged against the thread the turn was dispatched
        // into (H67-2): a non-fresh turn dispatched into a known
        // thread whose tab now shows a different one landed
        // foreign (the user switched threads mid-turn), so that
        // thread is never blessed, the prior record stands for
        // resume, and the answer attribution is unproven --
        // uncertain at pinned-thread-drift, dispatched, never
        // resent and never served as this turn's reply. A fresh
        // turn legitimately lands on its new thread, and a turn
        // dispatched at the root legitimately gains the identity
        // the site assigns it; both record the landed identity.
        // Landing on no identity (root, off-origin, tab closed
        // after the reply) shows no foreign thread, so the reply
        // stands and a prior proven identity is kept for resume
        // instead of being overwritten with null.
        const landedTab = await tabById(tab.id);
        const landed = landedTab
            && tabOnSite(landedTab, command.siteId)
          ? tabThreadIdentity(landedTab) : null;
        if (!fresh && preDispatchIdentity !== null
          && landed !== null && landed !== preDispatchIdentity)
          return { result: { ok: false,
            error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
            errorStage: "pinned-thread-drift" }, settled };
        // A tab already navigating away (pendingUrl, H72-2) has
        // not settled on the landed thread: its effective
        // identity is the navigation TARGET, which may be the
        // user's personal thread, so a fresh/root success must
        // never bless it as proven. The prior record stands and
        // the unproven target stays refused at classification.
        if (!tabPendingUrl(landedTab)
          && (landed !== null || fresh || !established
            || established.identity === null))
          establishedThreads.set(command.siteId, {
            tabId: tab.id, identity: landed, abandoned: false,
            proven: true });
      } else {
        await recordUncertainThread(validated);
      }
      return { result: validated, settled };
    } catch (error) {
      if (error?.message === "op-timeout") {
        const result = command.op === "chat-turn"
          ? { ok: false, error: "BROWSER_TURN_UNCERTAIN",
              dispatched: true, errorStage: "op-deadline" }
          : { ok: false, error: "BROWSER_UI_TIMEOUT",
              dispatched: false, errorStage: "op-deadline",
              field: "timeoutMs" };
        await recordUncertainThread(result);
        return { result, settled };
      }
      // A closed message port mid-chat may mean the tab navigated
      // after dispatch: uncertain, never resent. No receiver at
      // all means nothing was dispatched.
      if (command.op === "chat-turn"
        && /message port closed/i.test(error?.message || "")) {
        const result = { ok: false,
          error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
          errorStage: "tab-message" };
        await recordUncertainThread(result);
        return { result, settled };
      }
      if (isNoReceiverError(error)) {
        // Proven no listener existed: nothing was dispatched, so
        // a host disconnect from here on is again not-dispatched
        // until a retry actually sends.
        if (entry) entry.dispatched = false;
        // Fresh snapshot: the pre-send tab object cannot show a
        // redirect that began after waitTabLoaded returned.
        const freshTab = await tabById(tab.id);
        if (!freshTab)
          return { result: { ok: false,
            error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
            errorStage: "tab-open" }, settled };
        if (tabRedirectsOffSite(freshTab, command.siteId)) {
          // Same H63-2 split: a readable foreign target is not a
          // sign-in redirect, and no listener existed, so nothing
          // was dispatched either way.
          if (offOriginKind(freshTab, command.siteId) === "foreign") {
            if (established && !fresh)
              return { result:
                pinnedDriftResult("pinned-tab-off-origin"),
                settled };
            dropPin(command.siteId);
            return { result: { ok: false,
              error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
              errorStage: "pinned-tab-off-origin" }, settled };
          }
          if (!cancelled() && remainingMs() >= 250)
            await focusTab(freshTab).catch(() => {});
          if (cancelled())
            return { result: hostDisconnectedResult(entry), settled };
          if (remainingMs() < 250)
            return { result: dropped(), settled };
          return { result: { ok: false,
            error: "BROWSER_LOGIN_REQUIRED", dispatched: false,
            authState: "off-origin-redirect",
            errorStage: "gate-login" }, settled };
        }
        if (tabIsNavigating(freshTab)) {
          if (attempt < 39 && remainingMs() >= 250) {
            const loaded = await waitTabLoaded(freshTab.id,
              remainingMs());
            if (!loaded)
              return { result: { ok: false,
                error: "BROWSER_TAB_UNAVAILABLE",
                dispatched: false, errorStage: "tab-open" },
                settled };
            tab = loaded;
            if (!tabIsNavigating(tab)
              && !tabRedirectsOffSite(tab, command.siteId))
              continue;
            // Still loading after one 30s-capped wait but the
            // op budget remains (H25-5): keep waiting instead
            // of reporting UI_TIMEOUT before the deadline the
            // host actually set. Nothing was dispatched.
            if (remainingMs() >= 250) continue;
          }
          // Still loading/redirecting when the bounded wait (or
          // the op deadline) ran out: wait for the load, then
          // retry. Reloading an already-loading tab is not the
          // fix, and nothing was dispatched. Stage stays the
          // shared tab-message enum value; BROWSER_UI_TIMEOUT +
          // tab-message is this loading verdict and no other.
          return { result: { ok: false,
            error: "BROWSER_UI_TIMEOUT", dispatched: false,
            errorStage: "tab-message", field: "timeoutMs" },
            settled };
        }
        // Finished loading, on-site, still no receiver: the
        // content script was orphaned by an extension
        // update/reload, so reloading that one tab is the exact
        // next step — name it instead of a generic unavailable.
        return { result: { ok: false,
          error: "BROWSER_TAB_RELOAD_REQUIRED", dispatched: false,
          errorStage: "content-script-orphaned" },
          settled };
      }
      // Any other rejection after the send left this worker proves
      // nothing about delivery: the content script may have
      // received the op (and, for chat, dispatched the turn)
      // before the port failed. The old generic verdict claimed
      // dispatched:false here, laundering a possibly-landed turn
      // into a safe-to-resend one -- a duplicate-send risk. Chat
      // fails uncertain (monitor: do-not-resend-check-site-tab);
      // discovery dispatched no turn, so its not-dispatched
      // verdict stays exact. Only the proven pre-dispatch paths
      // above (no receiver, synchronous throw) may claim false
      // for a chat turn.
      if (command.op === "chat-turn") {
        const result = { ok: false,
          error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
          errorStage: "tab-message" };
        await recordUncertainThread(result);
        return { result, settled };
      }
      return { result: { ok: false,
        error: "BROWSER_TAB_UNAVAILABLE", dispatched: false,
        errorStage: "tab-message" }, settled };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  // Unreachable: the last attempt always returns above. Fail
  // closed with the loading verdict rather than sending again.
  return { ok: false, error: "BROWSER_UI_TIMEOUT",
    dispatched: false, errorStage: "tab-message",
    field: "timeoutMs" };
}
// Serialize per site: ops and open-site share one queue per site so
// two turns never interleave in one tab and concurrent open-site
// calls (or an open racing an op's tab creation) can never create
// duplicate tabs for the same site. A repeated in-flight requestId
// joins the same run instead of dispatching a second turn. The
// queue is BOUNDED (cycle 34 E33-3, mirroring the host session cap
// of 32): queued work retains its prompt, and each turn may run
// minutes behind a human gate, so excess work fails closed at once
// as BROWSER_SESSION_CAPACITY at inner stage queue-capacity
// (monitor: conversation-busy, wait for the current operation;
// nothing was dispatched) instead of piling up unbounded behind a
// hung tab. A queued op's deadline is also enforced WHILE it waits,
// not only when it reaches the head: expiry fails the caller
// promptly with the precise not-dispatched queue-deadline verdict
// and the expired op never dispatches when its slot arrives.
const SITE_QUEUE_CAP = 32;
// Retained-chain bound (cycle 52 H51-5): freeing the live depth
// slot on queue expiry/host-death cancellation did not free the
// memory -- the promise chain node (and its closure over the
// command, prompt included) stays retained until every
// predecessor settles, so expiry/cancellation churn behind a
// hung head retained max-size prompts without bound despite
// the depth cap. Retained nodes and retained prompt chars are
// therefore counted from enqueue until the chain node itself
// settles (started, skipped-expired and skipped-cancelled
// alike), and excess work refuses at the same exact
// queue-capacity verdict. The chars bound equals the depth
// cap's worst case (32 max-size prompts), so no queue the
// depth cap alone admitted is newly refused on chars; the
// node bound allows one full depth-cap of dead nodes beside a
// full live queue before refusing.
const SITE_RETAINED_CAP = 64;
const SITE_RETAINED_CHARS_CAP = SITE_QUEUE_CAP * MAX_PROMPT_CHARS;
const siteQueues = new Map();
const siteQueueDepth = new Map();
const siteRetained = new Map();
const inFlight = new Map();
// Bounded settled-verdict tombstones (cycle 34 E33-1): after a run
// settles, its verdict is retained briefly so a late duplicate of
// the same requestId + command receives the settled verdict (the
// proven answer, or the exact failure) instead of dispatching a
// fresh second turn. Bounded by count and age; past either bound
// the requestId is forgotten and a repeat is a new deliberate turn.
//
// Uncertain tombstones are a separate retention class (H69-2): a
// settled chat verdict that is not a proven success and not
// proven not-dispatched (dispatched true, or unknown) is the only
// record stopping a retry from duplicate-sending a turn that may
// already have landed, yet the shared 64-count bound evicted it
// after ~64 unrelated ops settled. Uncertain records are therefore
// never count-evicted by unrelated volume and never count toward
// the ordinary bound; they expire only by time, on a generous
// window. Memory stays bounded another way: their verdicts carry
// no answer text, and past a hard cap of retained uncertain
// records new chat work refuses proven-not-dispatched at
// queue-capacity (enqueueOp) rather than evicting one -- losing a
// do-not-resend record to admit new work is exactly the duplicate
// this class exists to prevent. Ordinary tombstones (proven
// success, proven not-dispatched, discovery) keep the exact
// 64-count / 10-minute semantics above.
const TOMBSTONE_CAP = 64;
const TOMBSTONE_TTL_MS = 10 * 60 * 1000;
const UNCERTAIN_TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const UNCERTAIN_TOMBSTONE_CAP = 1024;
const isUncertainTombstone = (entry) => entry.op === "chat-turn"
  && entry.verdict?.ok !== true
  && entry.verdict?.dispatched !== false;
function pruneTombstones(now = Date.now()) {
  const tombstones = [];
  for (const [requestId, entry] of inFlight) {
    if (entry.settledAt === null) continue;
    const ttl = isUncertainTombstone(entry)
      ? UNCERTAIN_TOMBSTONE_TTL_MS : TOMBSTONE_TTL_MS;
    if (now - entry.settledAt >= ttl)
      inFlight.delete(requestId);
    else if (!isUncertainTombstone(entry))
      tombstones.push([requestId, entry.settledAt]);
  }
  tombstones.sort((a, b) => a[1] - b[1]);
  while (tombstones.length > TOMBSTONE_CAP) {
    const [requestId] = tombstones.shift();
    inFlight.delete(requestId);
  }
}
function uncertainTombstoneCount() {
  let count = 0;
  for (const entry of inFlight.values())
    if (entry.settledAt !== null && isUncertainTombstone(entry))
      count++;
  return count;
}
function queueCapacityResult(entry, siteId) {
  // Open-site replies carry no dispatched field (host shape); an
  // op refused at capacity dispatched nothing, proven. The exact
  // live depth and bound ride along (H41-3) so the caller/monitor/
  // popup name why, where and the wait next step, never a bare
  // capacity code.
  const retained = siteRetained.get(siteId)
    ?? { depth: 0, chars: 0 };
  const queue = { queueDepth: siteQueueDepth.get(siteId) ?? 0,
    queueCap: SITE_QUEUE_CAP,
    retainedDepth: retained.depth,
    retainedCap: SITE_RETAINED_CAP,
    retainedChars: retained.chars,
    retainedCharsCap: SITE_RETAINED_CHARS_CAP };
  return entry?.kind === "open-site"
    ? { ok: false, error: "BROWSER_SESSION_CAPACITY",
        errorStage: "queue-capacity", ...queue }
    : { ok: false, error: "BROWSER_SESSION_CAPACITY",
        dispatched: false, errorStage: "queue-capacity", ...queue };
}
function enqueueSite(siteId, operation, entry, queuedDeadline = null) {
  // Work bound to a host generation that already died (stale port
  // message, or disconnect before enqueue) is cancelled at once:
  // it must never dispatch, and its caller fails promptly instead
  // of waiting behind a long tab op for a verdict already known.
  entry.cancelled = entry.cancelled === true
    || entry.generation !== liveGeneration;
  entry.cancelledDispatched ??= entry.dispatched === true;
  // Self-update reload pending (E5): refuse new site work before
  // dispatch instead of accepting work the reload would kill or
  // queueing it behind a worker about to be replaced. Already
  // accepted work is untouched and drains with real verdicts;
  // dead-generation work keeps its host-death verdict above.
  if (extensionReloadPending && !entry.cancelled)
    return { result: Promise.resolve(updateReloadResult(entry)),
      settled: Promise.resolve(), entry, refused: true };
  const retainedNow = siteRetained.get(siteId)
    ?? { depth: 0, chars: 0 };
  const entryRetainedChars = Number.isInteger(entry.retainedChars)
    && entry.retainedChars > 0 ? entry.retainedChars : 0;
  if (!entry.cancelled
      && ((siteQueueDepth.get(siteId) ?? 0) >= SITE_QUEUE_CAP
        || retainedNow.depth >= SITE_RETAINED_CAP
        || retainedNow.chars + entryRetainedChars
          > SITE_RETAINED_CHARS_CAP))
    return { result: Promise.resolve(
        queueCapacityResult(entry, siteId)),
      settled: Promise.resolve(), entry, capacity: true };
  if (entry.cancelled) {
    // Already dead on arrival: never counted against depth and
    // never chained behind live work (H41-3). Chaining it held a
    // depth slot (and a retained queue node) until every
    // predecessor settled, so a dead host generation's queued
    // work capacity-bricked its replacement. The verdict is
    // already known by dispatch state; FIFO of live work is
    // untouched because this entry can never run.
    return { result: Promise.resolve(hostDisconnectedResult(entry)),
      settled: Promise.resolve(), entry };
  }
  siteQueueDepth.set(siteId, (siteQueueDepth.get(siteId) ?? 0) + 1);
  // Retained accounting (H51-5): counted until this chain node
  // settles, NOT freed on queue expiry/cancellation -- the node
  // and its prompt closure are retained until then either way.
  const retained = siteRetained.get(siteId) ?? { depth: 0, chars: 0 };
  retained.depth++;
  retained.chars += entryRetainedChars;
  siteRetained.set(siteId, retained);
  let retainedCounted = true;
  const freeRetained = () => {
    if (!retainedCounted) return;
    retainedCounted = false;
    const current = siteRetained.get(siteId);
    if (!current) return;
    current.depth--;
    current.chars -= entryRetainedChars;
    if (current.depth <= 0) siteRetained.delete(siteId);
  };
  // Depth is freed exactly once: at settlement for live/started
  // work, or immediately when queued work dies (cancelled by
  // host death or queue-deadline expiry) before it starts.
  let depthCounted = true;
  entry.freeQueuedDepth = () => {
    if (!depthCounted) return;
    depthCounted = false;
    const depth = (siteQueueDepth.get(siteId) ?? 1) - 1;
    if (depth > 0) siteQueueDepth.set(siteId, depth);
    else siteQueueDepth.delete(siteId);
  };
  const cancelPromise = new Promise((resolve) => {
    entry.cancelResolve = resolve;
  });
  // Deadline enforced while queued: the caller is answered at
  // expiry (250 ms dispatch margin, the same bound runOp applies
  // at the head) instead of whenever the queue drains, and start()
  // below skips the operation so an expired op never dispatches
  // late into a tab whose host already gave up (duplicate risk).
  let expireTimer = null;
  const expirePromise = new Promise((resolve) => {
    entry.expireResolve = resolve;
  });
  if (queuedDeadline && !entry.cancelled) {
    const waitMs = queuedDeadline.deadlineAt - 250 - Date.now();
    const expire = () => {
      if (entry.started || entry.cancelled || entry.expired) return;
      entry.expired = true;
      // Expired while queued: free depth now (H41-3), not when
      // the queue tail eventually reaches this dead node.
      entry.freeQueuedDepth?.();
      entry.expireResolve(queuedDeadline.verdict());
    };
    if (waitMs <= 0) expire();
    else expireTimer = setTimeout(expire, waitMs);
  }
  pendingSiteWork.add(entry);
  // Accepted site work holds the MV3 keepalive (H83-14) until
  // its chain node settles -- the same drain point that frees
  // pendingSiteWork below -- so a queued or dispatched op is
  // never left in a worker Chrome may idle-kill mid-flight.
  const releaseKeepAlive = acquireWorkerKeepAlive();
  const previous = siteQueues.get(siteId) || Promise.resolve();
  const start = () => {
    if (expireTimer) { clearTimeout(expireTimer); expireTimer = null; }
    // Cancelled or expired while queued: skip the operation
    // entirely, so a reconnect (or the queue advancing) never
    // replays it and an expired op never dispatches.
    if (siteWorkCancelled(entry))
      return { result: hostDisconnectedResult(entry) };
    if (entry.expired)
      return { result: queuedDeadline.verdict() };
    entry.started = true;
    return operation(entry);
  };
  const run = previous.then(start, start);
  // Queue tail waits for tab-op settlement, not just the reply:
  // an op-timeout reply must not release the next turn into a tab
  // whose previous dispatch is still running. Cancellation does
  // not shorten the tail either: a dispatched chat cancelled by
  // host death still holds the queue until the tab op settles,
  // so the next host generation cannot interleave with it.
  const settled = run.then(
    (value) => value?.settled ?? value, () => {}).then(() => {}, () => {});
  siteQueues.set(siteId, settled);
  settled.then(() => {
    pendingSiteWork.delete(entry);
    releaseKeepAlive();
    // Last accepted work drained: a deferred self-update reload
    // may now run (E5). No-op unless one is pending.
    maybeScheduleExtensionReload();
    if (expireTimer) { clearTimeout(expireTimer); expireTimer = null; }
    // No-op if queued death already freed the slot (H41-3).
    entry.freeQueuedDepth?.();
    // The chain node has settled: its closure/prompt retention
    // ends here, and only here (H51-5).
    freeRetained();
  });
  const runResult = run.then((value) =>
    value && typeof value === "object" && "result" in value
      ? value.result : value);
  // The caller fails promptly on host death by dispatch state,
  // and at queue-deadline expiry with the not-dispatched verdict,
  // even while the queue slot itself waits for tab settlement.
  const result = Promise.race([
    runResult,
    cancelPromise.then(() => hostDisconnectedResult(entry)),
    expirePromise
  ]);
  if (entry.cancelled) entry.cancelResolve();
  return { result, settled, entry };
}
// Dedupe fingerprint hash (cyrb53): the fingerprint binds the
// prompt by hash + length only, never retaining the full prompt
// text in the dedupe/tombstone entry for its whole lifetime
// (cycle 34 E33-3); the queued command itself is the only copy.
function fingerprintHash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
    ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
    ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}:${(h1 >>> 0).toString(16)}`;
}
function enqueueOp(requestId, command, generation) {
  // Dedupe binds the whole command, not the requestId alone: the
  // same requestId carrying a different site/op/model/prompt is
  // a different turn, and joining it to the first run would
  // report the first turn's answer for a prompt never dispatched.
  // freshConversation and timeoutMs are part of that identity
  // too (normalized by validateOp: fresh only when exactly true,
  // timeoutMs always the effective bound, so an omitted timeout
  // and the explicit default still dedupe as one retry): a twin
  // differing only in either must not join the first run's
  // execution or verdict.
  const fingerprint = JSON.stringify([command.op, command.siteId,
    command.model,
    command.prompt === undefined ? null
      : [fingerprintHash(command.prompt), command.prompt.length],
    command.freshConversation === true, command.timeoutMs]);
  pruneTombstones();
  const existing = inFlight.get(requestId);
  if (existing) {
    if (existing.fingerprint === fingerprint) {
      // A repeat after host death joins the cancelled/uncertain
      // verdict of the original run; it never dispatches again.
      // Once settled, the tombstone verdict itself is final and
      // is delivered as-is (entry null: the dead-generation
      // success rewrite in handle must not launder a proven
      // settled answer back into uncertain for the retry that
      // asked for exactly this requestId + command).
      return existing.settledAt !== null
        ? { result: Promise.resolve({ ...existing.verdict }),
            entry: null }
        : { result: existing.result, entry: existing.work };
    }
    // Fingerprint mismatch (cycle 34 E33-1): the duplicate itself
    // never dispatches, but claiming dispatched:false while the
    // ORIGINAL chat under this requestId is still running (or
    // settled dispatched) invited the caller to resend and
    // duplicate the original turn. A chat duplicate therefore
    // fails dispatch-unknown/do-not-resend (op-in-flight) unless
    // the original is proven not-dispatched or dispatched no
    // turn (discovery); only then is not-dispatched exact. A
    // discovery duplicate dispatched no turn either way, so its
    // exact verdict is busy/wait while the original runs.
    const originalMayHaveDispatched = existing.op === "chat-turn"
      && existing.verdict?.dispatched !== false;
    if (command.op === "chat-turn" && originalMayHaveDispatched)
      return { result: Promise.resolve({ ok: false,
            error: "BROWSER_TURN_UNCERTAIN", dispatched: true,
            errorStage: "op-in-flight", field: "requestId" }),
          entry: null };
    if (command.op === "discover-models"
        && existing.settledAt === null)
      return { result: Promise.resolve({ ok: false,
            error: "BROWSER_CONVERSATION_BUSY", dispatched: false,
            errorStage: "op-in-flight", field: "requestId" }),
          entry: null };
    return { result: Promise.resolve({ ok: false,
          error: "BROWSER_REQUEST_INVALID", dispatched: false,
          errorStage: "request-shape", field: "requestId" }),
        entry: null };
  }
  // Uncertain-tombstone hard cap (H69-2): retained do-not-resend
  // records are never evicted to admit new work, so a new chat
  // past the cap refuses proven-not-dispatched at the exact
  // queue-capacity stage (monitor: conversation-busy, wait for
  // the current operation) with no dedupe entry registered, so
  // the same requestId may retry once records expire by time.
  // Discovery dispatches no turn and is never refused by this.
  if (command.op === "chat-turn"
      && uncertainTombstoneCount() >= UNCERTAIN_TOMBSTONE_CAP)
    return { result: Promise.resolve(queueCapacityResult(
        { kind: "op" }, command.siteId)), entry: null };
  command.deadlineAt = Date.now() + command.timeoutMs;
  const work = { kind: "op", op: command.op, siteId: command.siteId,
    generation, started: false, dispatched: false, cancelled: false,
    failureStage: "tab-open",
    // Prompt chars this queue node retains until it settles
    // (H51-5); discovery retains no prompt.
    retainedChars: typeof command.prompt === "string"
      ? command.prompt.length : 0 };
  const queued = enqueueSite(command.siteId,
    (entry) => runOp(command, entry), work,
    { deadlineAt: command.deadlineAt,
      verdict: () => ({ ok: false, error: "BROWSER_UI_TIMEOUT",
        dispatched: false, errorStage: "queue-deadline",
        field: "timeoutMs" }) });
  // Refused at capacity (or by a pending self-update reload,
  // E5): no dedupe entry is registered, so the same requestId
  // may retry once the queue drains / the reload finishes
  // instead of joining a refusal verdict from a tombstone.
  if (queued.capacity || queued.refused)
    return { result: queued.result, entry: null };
  const entry = { fingerprint, result: queued.result, work,
    op: command.op, verdict: null, settledAt: null };
  queued.result.then((value) => { entry.verdict = value; },
    () => {});
  inFlight.set(requestId, entry);
  // The dedupe entry lives past settlement as a bounded tombstone
  // (above), not only until the reply: after an op-timeout
  // (uncertain) reply the dispatch may still be running in the
  // tab, and a repeated requestId in that window previously
  // queued a second dispatch behind settlement; after settlement
  // a late repeat previously dispatched a fresh turn outright.
  queued.settled.then(() => {
    if (inFlight.get(requestId) !== entry) return;
    entry.settledAt = Date.now();
    pruneTombstones(entry.settledAt);
  });
  return { result: queued.result, entry: work };
}
// Queued open-site deadline: the host IPC wait for open-site is
// 15s, but open shares the per-site queue with ops that may run
// for minutes. Without a deadline a queued open executed long
// after the host gave up, creating/focusing a tab nobody was
// waiting for. The default stays inside the host wait; a caller
// may name a shorter bounded timeoutMs. An expired open is
// dropped before any create/focus side effect.
const OPEN_SITE_DEADLINE_MS = 12000;
async function openSite(siteId, site, deadlineAt, entry) {
  const expired = () => Date.now() >= deadlineAt;
  // Open-site replies carry no dispatched field (host shape); the
  // old dropped verdict included one and was rejected as invalid.
  const dropped = () => ({ ok: false, error: "BROWSER_UI_TIMEOUT",
    errorStage: "queue-deadline", field: "timeoutMs" });
  const cancelled = () => siteWorkCancelled(entry);
  // Expiry and host death are re-checked before every side
  // effect (watch, create, pin, focus): an open that expired or
  // lost its host while queued or while looking tabs up creates,
  // focuses and pins nothing.
  if (cancelled()) return hostDisconnectedResult(entry);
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
      if (tab && !cancelled() && !expired())
        watchTabs.set(siteId, tab.id);
    }
  }
  if (cancelled()) return hostDisconnectedResult(entry);
  if (expired()) return dropped();
  if (!tab) {
    // Explicit Connect: the user asked to sign in manually, so
    // this one creation activates (and focusTab below surfaces)
    // the tab -- the human-action exception to H85-7.
    tab = await createSiteTab(site.url, entry, true);
    // Pin even if expiry/death landed during creation: the tab is
    // MaxRouter's own, and leaving it unpinned would orphan it.
    // The checks below still stop any further focus or probe.
    pinTab(siteId, tab.id);
    created = true;
  }
  if (cancelled()) return hostDisconnectedResult(entry);
  if (expired()) return dropped();
  await focusTab(tab);
  if (cancelled()) return hostDisconnectedResult(entry);
  if (expired()) return dropped();
  return { ok: true, siteId, created, ...(await tabState(tab, siteId)) };
}
async function handle(message, generation = liveGeneration) {
  const rawRequestId = message?.requestId;
  const requestId = typeof rawRequestId === "string"
    && rawRequestId.length <= 128 ? rawRequestId : "invalid";
  // Dispatch truth and exact failure stage, tracked across the
  // try so the catch below never flattens a dispatched chat into
  // a generic tab-open failure (which read as safe to resend).
  let workEntry = null;
  let failureStage = "tab-open";
  try {
    // An empty/invalid requestId must never dispatch: every such
    // request previously shared one dedupe key ("" or the
    // "invalid" placeholder), so unrelated turns joined each
    // other's run and verdict. Refuse before any side effect,
    // naming the exact field; the host's own ids are UUIDs.
    if (typeof rawRequestId !== "string"
      || !/^[A-Za-z0-9_-]{1,128}$/.test(rawRequestId)) {
      const isOp = ["discover-models", "chat-turn"]
        .includes(message?.type);
      noteBridgeError(
        ["ping", "open-site", "site-state", "discover-models",
          "chat-turn"].includes(message?.type)
          ? message.type : "ping",
        message?.siteId, "BROWSER_REQUEST_INVALID", "requestId",
        false, { errorStage: "request-shape" });
      return reply({ requestId, ok: false,
        error: "BROWSER_REQUEST_INVALID",
        ...(isOp ? { dispatched: false } : {}),
        errorStage: "request-shape", field: "requestId" },
        generation);
    }
    if (message?.type === "ping") return reply({ requestId, ok: true, state: "ready",
      extensionId: chrome.runtime.id,
      extensionVersion: chrome.runtime.getManifest?.().version ?? "unknown" },
      generation);
    if (message?.type === "discover-models" || message?.type === "chat-turn") {
      failureStage = "request-shape";
      const command = validateOp(message);
      if (!command || command.invalidField || command.unsupported) {
        const error = command?.unsupported
          ? "EXISTING_BROWSER_SITE_UNSUPPORTED"
          : "BROWSER_REQUEST_INVALID";
        // The exact rejected field (e.g. timeoutMs past the
        // aligned 600s bound) is named for the popup/monitor
        // instead of a bare invalid-request code. An unsupported
        // site names its exact inner stage the same way.
        // Unknown site is a request-shape error naming siteId,
        // never mapping-missing (H25-8): mapping-missing means a
        // registered site with no reviewed map, which the
        // unsupported branch above already names exactly.
        const knownSite = typeof message.siteId === "string"
          && Object.hasOwn(SITES, message.siteId);
        noteBridgeError(message.type, message.siteId, error,
          command?.invalidField ?? (knownSite ? null : "siteId"),
          false, { errorStage: command?.unsupported
            ? command.errorStage : "request-shape" });
        return reply({ requestId, ok: false, error, dispatched: false,
          errorStage: command?.unsupported
            ? command.errorStage : "request-shape",
          ...(command?.invalidField
            ? { field: command.invalidField }
            : knownSite ? {} : { field: "siteId" }) }, generation);
      }
      const queued = enqueueOp(requestId, command, generation);
      workEntry = queued.entry;
      failureStage = "tab-message";
      let result = await queued.result;
      // Host died after the tab answered but before this reply:
      // the answer never reached the requester, so a dispatched
      // chat is dispatch-unknown, never a delivered success.
      if (result.ok === true && queued.entry
        && siteWorkCancelled(queued.entry))
        result = hostDisconnectedResult(queued.entry);
      if (result.ok === false)
        noteBridgeError(message.type, message.siteId, result.error,
          result.field, result.dispatched, result);
      return reply({ requestId, ...result }, generation);
    }
    // Own-property lookup only: "constructor"/"__proto__" must not
    // resolve through Object.prototype as a reviewed site.
    const site = typeof message?.siteId === "string"
      && Object.hasOwn(SITES, message.siteId) ? SITES[message.siteId] : null;
    if (!site || !["open-site", "site-state"].includes(message.type)) {
      // Name the field actually wrong (H25-8): an unknown
      // command type with a valid site was reported as an
      // invalid siteId, sending diagnosis to the wrong field.
      const field = !site ? "siteId" : "type";
      noteBridgeError(
        ["open-site", "site-state"].includes(message?.type)
          ? message.type : "ping",
        message?.siteId, "EXISTING_BROWSER_SITE_INVALID", field,
        false, { errorStage: "request-shape" });
      return reply({ requestId, ok: false,
        error: "EXISTING_BROWSER_SITE_INVALID",
        errorStage: "request-shape", field }, generation);
    }
    if (message.type === "open-site") {
      if (message.timeoutMs !== undefined
        && !validTimeoutMs(message.timeoutMs)) {
        noteBridgeError(message.type, message.siteId,
          "BROWSER_REQUEST_INVALID", "timeoutMs", false);
        // No dispatched field: open-site reply shape forbids it.
        return reply({ requestId, ok: false,
          error: "BROWSER_REQUEST_INVALID",
          errorStage: "request-shape", field: "timeoutMs" },
          generation);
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
      const work = { kind: "open-site", siteId: message.siteId,
        generation, started: false, dispatched: false,
        cancelled: false };
      workEntry = work;
      const queued = enqueueSite(message.siteId,
        (entry) => openSite(message.siteId, site, deadlineAt, entry),
        work,
        { deadlineAt,
          verdict: () => ({ ok: false, error: "BROWSER_UI_TIMEOUT",
            errorStage: "queue-deadline", field: "timeoutMs" }) });
      let result = await queued.result;
      if (result.ok === true && siteWorkCancelled(work))
        result = hostDisconnectedResult(work);
      if (result.ok === false)
        noteBridgeError(message.type, message.siteId, result.error,
          result.field, result.dispatched, result);
      return reply({ requestId, ...result }, generation);
    }
    // Read-only poll: never pin or adopt. It reports the managed
    // tab, else the sign-in watch tab, else any existing site
    // tab, without making any of them the conversation.
    const tab = await observedTab(message.siteId);
    if (!tab) return reply({ requestId, ok: true, siteId: message.siteId, origin: site.origin, state: "not-open", created: false, session: "browser-managed", guidance: "open-tab" }, generation);
    reply({ requestId, ok: true, siteId: message.siteId, created: false, ...(await tabState(tab, message.siteId)) }, generation);
  } catch {
    // Preserve dispatch truth and the exact stage reached: a
    // chat already sent to the tab is uncertain/do-not-resend,
    // never a generic tab-open failure; a failure before the
    // send (or a discovery, which dispatches no turn) is proven
    // not-dispatched at the stage it actually reached.
    const isOp = ["discover-models", "chat-turn"]
      .includes(message?.type);
    const dispatched = message?.type === "chat-turn"
      && workEntry?.dispatched === true;
    const error = dispatched
      ? "BROWSER_TURN_UNCERTAIN" : "EXISTING_BROWSER_TAB_FAILED";
    const errorStage = dispatched ? "tab-message"
      : workEntry?.failureStage ?? failureStage;
    noteBridgeError(
      ["ping", "open-site", "site-state", "discover-models", "chat-turn"]
        .includes(message?.type) ? message.type : "ping",
      message?.siteId, error, null,
      isOp ? dispatched : false, { errorStage });
    reply({ requestId, ok: false, error,
      ...(isOp ? { dispatched } : {}), errorStage }, generation);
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
      ? event.dispatched : null,
    durationMs: Number.isInteger(event.durationMs)
      && event.durationMs >= 0 && event.durationMs <= 604800000
      ? event.durationMs : null,
    errorClass: token(event.errorClass, /^[a-z][a-z0-9-]{0,63}$/),
    rootCause: token(event.rootCause, /^[a-z][a-z0-9-]{0,63}$/),
    gate: token(event.gate, /^[a-z][a-z0-9-]{0,63}$/),
    gateSignal: token(event.gateSignal, /^[a-z][a-z0-9-]{0,63}$/),
    challengeKind: token(event.challengeKind, /^[a-z][a-z0-9-]{0,63}$/),
    httpStatus: Number.isInteger(event.httpStatus)
      && event.httpStatus >= 100 && event.httpStatus <= 599
      ? event.httpStatus : null,
    missingControls: (Array.isArray(event.missingControls)
      ? event.missingControls : [])
      .filter((entry) => typeof entry === "string"
        && /^[A-Za-z][A-Za-z0-9 ]{0,31}$/.test(entry)).slice(0, 14),
    evidence: event.evidence && typeof event.evidence === "object"
      && !Array.isArray(event.evidence) ? {
        // typeof first: RegExp.test coerces null/undefined to the
        // strings "null"/"undefined", which match the token shape
        // -- absent evidence was invented as present/missing
        // entries. Absent values stay absent.
        present: (Array.isArray(event.evidence.present)
          ? event.evidence.present : [])
          .filter((f) => typeof f === "string"
            && /^[a-z][a-z0-9-]{0,63}$/.test(f)).slice(0, 16),
        missing: (Array.isArray(event.evidence.missing)
          ? event.evidence.missing : [])
          .filter((f) => typeof f === "string"
            && /^[a-z][a-z0-9-]{0,63}$/.test(f)).slice(0, 16),
        complete: event.evidence.complete === true,
        completeWith: token(event.evidence.completeWith,
          /^[a-z][a-z0-9-]{0,63}$/)
      } : null,
    repeatCount: Number.isInteger(event.repeatCount)
      && event.repeatCount >= 1 && event.repeatCount <= 100000
      ? event.repeatCount : null,
    globalSeq: Number.isInteger(event.globalSeq)
      && event.globalSeq >= 0 && event.globalSeq <= 1000000000
      ? event.globalSeq : null
  };
}
function sanitizeMonitor(monitor, recentLimit) {
  if (!monitor || typeof monitor !== "object" || Array.isArray(monitor))
    return null;
  // Invalid counts stay null (unknown), never an invented 0.
  const count = (value) => Number.isInteger(value) && value >= 0
    && value <= 1000000 ? value : null;
  const totals = monitor.totals || {};
  const tally = (value) => Object.fromEntries(
    Object.entries(value && typeof value === "object"
      && !Array.isArray(value) ? value : {}).slice(0, 32)
      .filter(([key]) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key))
      .map(([key, n]) => [key, count(n)]));
  return {
    totals: { events: count(totals.events),
      failures: count(totals.failures),
      successes: count(totals.successes) },
    bySite: tally(monitor.bySite),
    byOutcome: tally(monitor.byOutcome),
    byErrorCode: tally(monitor.byErrorCode),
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
    // Exact bridge verdict, never a blanket not-connected: a
    // reply timeout on a still-open port and a host-answered
    // failure both mean the bridge IS connected (the host is
    // silent/busy/broken, not absent); only a disconnect or a
    // failed connect is not-connected. A schema-mismatched
    // payload is a connected host speaking an incoherent shape.
    const failure = host?.error;
    const code = /^[A-Z][A-Z0-9_]{2,63}$/.test(failure?.message || "")
      ? failure.message
      : host && !failure ? "EXISTING_BROWSER_RESPONSE_INVALID"
      : "EXISTING_BROWSER_NOT_CONNECTED";
    const connected = failure
      ? failure.bridgeConnected === true : true;
    const state = !connected ? "not-connected"
      : code === "EXISTING_BROWSER_POPUP_TIMEOUT"
        ? "reply-timeout"
        : code === "EXISTING_BROWSER_RESPONSE_INVALID"
          ? "response-invalid" : "host-error";
    const cause = /^[a-z][a-z0-9-]{0,63}$/.test(failure?.cause || "")
      ? failure.cause
      : state === "reply-timeout" ? "bridge-reply-timeout"
      : state === "response-invalid" ? "response-invalid"
      : state === "host-error" ? "host-request-failed"
      : "extension-not-connected";
    const nextAction =
      /^[a-z][a-z0-9-]{0,63}$/.test(failure?.nextAction || "")
        ? failure.nextAction
        : state === "reply-timeout"
          ? "refresh-popup-then-restart-browser"
        : state === "response-invalid"
          ? "reload-extension-and-retry"
        : state === "host-error" ? "refresh-popup-then-retry"
        : "run-existing-browser-setup";
    const errorStage = ERROR_STAGES.has(failure?.errorStage)
      ? failure.errorStage
      : state === "reply-timeout" ? "op-deadline"
      : state === "response-invalid" ? "reply-shape"
      : state === "not-connected" ? "runtime-disposed" : null;
    // The probe's own failure is bridge status, not the last
    // operation error: it must not overwrite a real recorded error.
    return { ok: true, extensionVersion,
      bridge: { connected, state, hostVersion: "unknown",
        clientVersion: "unknown", clientSeenAt: null, error: code,
        ...(errorStage ? { errorStage } : {}),
        ...(BRIDGE_FIELDS.has(failure?.field)
          ? { field: failure.field } : {}),
        cause, nextAction },
      sites, lastError: lastBridgeError, monitor: null,
      recordingEnabled: null };
  }
  const monitor = sanitizeMonitor(host.monitor, 20);
  return { ok: true, extensionVersion,
    bridge: { connected: true, state: "connected",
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
      bySite: monitor.bySite, byOutcome: monitor.byOutcome,
      byErrorCode: monitor.byErrorCode,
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
        ? error.message : "EXISTING_BROWSER_POPUP_EXPORT_FAILED",
      // Exact why/where/next step for the export failure too: a
      // connected-but-silent bridge is never not-connected.
      ...(typeof error?.bridgeConnected === "boolean"
        ? { bridgeConnected: error.bridgeConnected } : {}),
      ...(ERROR_STAGES.has(error?.errorStage)
        ? { errorStage: error.errorStage } : {}),
      ...(/^[a-z][a-z0-9-]{0,63}$/.test(error?.cause || "")
        ? { cause: error.cause } : {}),
      ...(/^[a-z][a-z0-9-]{0,63}$/.test(error?.nextAction || "")
        ? { nextAction: error.nextAction } : {}) }));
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
let updateInFlightForce = false;
// An apply queued behind an in-flight check, and an apply that
// timed out with its late-reply waiter still registered
// (H63-6/H63-10): both mean an apply is or may still be
// running in the host, so a popup reopen must render
// Updating, never Checking, and no new check/apply may start
// beside it until the late reply lands or the grace expires.
let updateApplyQueued = 0;
let updateApplyTimedOut = false;
// The native host's update reply is validated at this boundary
// before it can drive the badge, the popup, or an extension
// reload: a check answers exactly up-to-date / update-available /
// ahead-of-release (with both versions), an apply answers
// exactly updated (with from/to versions), and a failure answers
// ok:false with a SELF_UPDATE_* code. Anything else (unknown or
// cross-operation state, missing/malformed version, non-boolean
// ok, malformed error code, non-object reply) is an exact
// unknown-status error naming the field, the received value, the
// expected states and the next step; it is never stored or
// rendered as up-to-date, and a late unknown reply never reloads
// the extension. Known shapes pass through unchanged.
const UPDATE_CHECK_STATES = ["up-to-date", "update-available",
  "ahead-of-release"];
const UPDATE_VERSION = /^\d+\.\d+$/;
function unknownUpdateState(message, type, field) {
  const received = message && typeof message === "object"
    && !Array.isArray(message) ? message.state : undefined;
  return { ok: false, error: "SELF_UPDATE_STATE_UNKNOWN",
    detail: { stage: "update-state-validation", operation: type,
      field,
      receivedState: typeof received === "string"
        ? received.slice(0, 64) : null,
      receivedStateType: received === null ? "null"
        : typeof received,
      expectedStates: type === "self-update-apply"
        ? ["updated"] : [...UPDATE_CHECK_STATES],
      nextStep: "Click Check again; if the unknown status "
        + "repeats, re-run the existing-browser setup so the "
        + "extension and native host copies match, then check "
        + "again. Do not treat this as up to date." } };
}
function validateUpdateState(message, type) {
  if (!message || typeof message !== "object"
    || Array.isArray(message))
    return unknownUpdateState(message, type, "state");
  if (message.ok === false)
    return typeof message.error === "string"
      && /^SELF_UPDATE_[A-Z_]+$/.test(message.error)
      ? message : unknownUpdateState(message, type, "error");
  if (message.ok !== true)
    return unknownUpdateState(message, type, "ok");
  const expected = type === "self-update-apply"
    ? ["updated"] : UPDATE_CHECK_STATES;
  if (!expected.includes(message.state))
    return unknownUpdateState(message, type, "state");
  const versionFields = message.state === "updated"
    ? ["fromVersion", "toVersion"]
    : ["currentVersion", "latestVersion"];
  const badField = versionFields.find((field) =>
    typeof message[field] !== "string"
    || !UPDATE_VERSION.test(message[field]));
  return badField
    ? unknownUpdateState(message, type, badField) : message;
}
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
  // Mark the reload pending at once (new site work is refused
  // proven-not-dispatched from this instant, update-reload),
  // but run it only once accepted site work has drained: a
  // dispatched chat settles with its real verdict first, never
  // killed mid-flight by the reload (cycle 49 E5). When idle
  // this is the same 1s popup-render delay as before; when busy
  // maybeScheduleExtensionReload fires from the drain hook in
  // enqueueSite. Both the apply reply and the late apply reply
  // route through here, so neither path can bypass the gate.
  extensionReloadPending = true;
  maybeScheduleExtensionReload();
}
function requestUpdate(type, timeoutMs, force = false) {
  // One request at a time, but an apply must never silently
  // resolve as the check that happened to be in flight (or the
  // reverse): a different type queues behind the current one.
  // A forced check likewise never joins a non-forced check in
  // flight (bug hunt cycle 51b, A20): that verdict may be the
  // native host's 6-hour cached up-to-date, so joining it would
  // answer an explicit popup check without any fresh check.
  // It queues behind it and then sends its own force:true
  // request, which the host answers with a real refetch.
  // Joining is still exact where freshness is not lost: a
  // non-forced check joins any in-flight check, and a forced
  // check joins an in-flight forced check.
  if (updateApplyTimedOut)
    return Promise.resolve({ ok: false,
      error: "SELF_UPDATE_APPLY_TIMEOUT" });
  if (updateInFlight) {
    if (updateInFlightType === type
      && (!force || updateInFlightForce)) return updateInFlight;
    // Popup reopen mid-apply (H63-10): its automatic check must
    // not queue behind the apply and render as Checking for up
    // to the apply bound. Answer the exact busy-apply shape
    // update.js already renders; reopening after the apply
    // settles checks for real. A startup check gets the same
    // truth and simply does nothing with it.
    if (type === "self-update-check"
      && (updateInFlightType === "self-update-apply"
        || updateApplyQueued > 0))
      return Promise.resolve({ busy: true, action: "apply" });
    if (type === "self-update-apply") updateApplyQueued++;
    return updateInFlight.then(() => {
      if (type === "self-update-apply") updateApplyQueued--;
      return requestUpdate(type, timeoutMs, force);
    });
  }
  updateInFlightType = type;
  updateInFlightForce = force === true;
  const seq = ++updateSeq;
  const requestId = `upd-${Date.now().toString(36)}-`
    + Math.random().toString(36).slice(2, 10);
  updateInFlight = new Promise((resolve) => {
    let timedOut = false;
    // A check may wait 210s and an apply 1800s on the native
    // host (plus the late-reply grace): hold the MV3 keepalive
    // (H83-14) for exactly that window, released when the
    // waiter answers, the late window closes, or sending fails.
    const releaseKeepAlive = acquireWorkerKeepAlive();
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
        releaseKeepAlive();
        if (type === "self-update-apply")
          updateApplyTimedOut = false;
      }, UPDATE_LATE_REPLY_GRACE_MS);
      lateTimer?.unref?.();
      // Post-apply-timeout (H63-6): the host apply may still be
      // running, so no new check/apply starts beside it until
      // the late reply or the grace expiry above.
      if (type === "self-update-apply") updateApplyTimedOut = true;
      resolve({ ok: false, error: type === "self-update-apply"
        ? "SELF_UPDATE_APPLY_TIMEOUT" : "SELF_UPDATE_CHECK_TIMEOUT" });
    }, timeoutMs);
    const waiter = (message) => {
      clearTimeout(timer);
      updateWaiters.delete(requestId);
      releaseKeepAlive();
      if (type === "self-update-apply")
        updateApplyTimedOut = false;
      const state = validateUpdateState(message, type);
      if (!timedOut) { resolve(state); return; }
      // Late reply after the caller already got the timeout.
      if (seq === updateSeq) {
        updateState = state;
        setUpdateBadge(state);
      }
      if (type === "self-update-apply" && state.ok === true
        && state.state === "updated")
        scheduleExtensionReload();
    };
    waiter.updateType = type;
    updateWaiters.set(requestId, waiter);
    try {
      connect(true).postMessage({ type, requestId, ...(force ? { force: true } : {}) });
    } catch {
      clearTimeout(timer);
      updateWaiters.delete(requestId);
      releaseKeepAlive();
      resolve({ ok: false, error: "SELF_UPDATE_FAILED" });
    }
  }).then((state) => {
    updateInFlight = null;
    updateInFlightType = null;
    updateInFlightForce = false;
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
  // Pin to the displayed version (H63-11): the host applies the
  // latest release at apply time, which may be newer than the
  // version the user was shown and approved. When a displayed
  // update-available verdict exists, force a fresh check first;
  // if the latest moved (or vanished), return that fresh
  // verdict for the user to approve instead of applying an
  // unseen version. The incomplete-apply repair path has no
  // displayed version and is never blocked by this. Residual:
  // a release landing between this check and the host apply
  // still needs a host-side expected-version pin.
  const displayed = updateState?.ok === true
    && updateState.state === "update-available"
    ? updateState.latestVersion : null;
  if (displayed && updateInFlightType !== "self-update-apply"
      && updateApplyQueued === 0 && !updateApplyTimedOut) {
    const fresh = await checkForUpdate(true);
    if (fresh?.busy) return fresh;
    if (!(fresh?.ok === true
      && fresh.state === "update-available"
      && fresh.latestVersion === displayed))
      return fresh;
  }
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
