// MaxRouter extension popup.
//
// Data flow: popup -> background worker (runtime message, popup
// sender only) -> native host (bounded popup-status / popup-export
// native messages) for the sanitized bug-monitor summary, plus a
// read-only per-site tab-state probe in the background worker. The
// extension never reads local files, cookies, storage or page text;
// everything rendered here is a closed enum, a two-number version, a
// timestamp or a count, written with textContent only.
"use strict";

const SITE_LABELS = {
  duckai: "Duck.ai", g4f: "G4F Chat", askai: "AskAI.free",
  "t3-chat": "T3 Chat", gemma: "Gemma AI", infinall: "Infinall",
  arena: "Arena", deepseek: "DeepSeek Chat"
};
const STATE_LABELS = {
  ready: "Ready", challenge: "Human check in tab",
  "login-required": "Sign-in needed in tab",
  "terms-required": "Terms review needed in tab",
  "rate-limited": "Usage quota reached in tab",
  "site-error": "Site error banner in tab", loading: "Loading",
  unknown: "Unknown", "not-open": "Tab not open",
  "reload-required": "Reload the site tab (extension updated)"
};
// Exact-cause closed enums (mirroring the content script): the
// popup renders them only when they match exactly, never as
// free text from a reply.
const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-open-unexpanded", "picker-open-expanded", "picker-trigger-ambiguous", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-identity-stale", "arena-identity-none", "arena-identity-multiple", "arena-identity-missing", "arena-identity-incomplete", "arena-identity-attribution", "arena-identity-account", "arena-identity-section", "arena-identity-label", "arena-identity-mentions", "arena-identity-picker-scope", "arena-identity-trigger", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "deepseek-deepthink-toggle", "deepseek-search-toggle", "deepseek-deepthink-state", "deepseek-search-state", "deepseek-deepthink-settle", "deepseek-search-settle", "deepseek-answers", "deepseek-model", "deepseek-busy", "deepseek-composer-draft", "deepseek-send", "deepseek-send-click", "deepseek-dispatch-evidence", "deepseek-answer-wait", "deepseek-answer-count", "deepseek-answer-too-large", "deepseek-quota-banner", "deepseek-capacity-banner", "deepseek-verification-banner", "deepseek-login-banner", "deepseek-site-error-banner", "deepseek-send-none", "deepseek-send-single", "deepseek-send-tie", "deepseek-send-row", "deepseek-send-named-unknown", "composer", "catalogue-validate", "send", "model-picker", "new-chat", "g4f-unsupported-connect", "g4f-unsupported-discovery", "g4f-unsupported-chat", "askai-unsupported-connect", "askai-unsupported-discovery", "askai-unsupported-chat", "t3-chat-unsupported-connect", "t3-chat-unsupported-discovery", "t3-chat-unsupported-chat", "infinall-unsupported-connect", "infinall-unsupported-discovery", "infinall-unsupported-chat", "gate-challenge", "gate-terms", "gate-quota", "gate-login", "composer-draft", "composer-attachment", "conversation-busy", "op-in-flight", "model-not-in-picker", "arena-model-not-in-picker", "arena-model-locked", "arena-mention-chip", "deepseek-mode-unknown", "deepseek-answer-shape", "answer-shape", "answer-size", "answer-empty", "turn-deadline", "send-click", "mapping-missing", "request-shape", "origin-mismatch", "queue-deadline", "queue-capacity", "tab-open", "tab-message", "op-deadline", "reply-shape", "content-script-orphaned", "unexpected-error", "conflict-active-conversation", "conflict-model-changed", "new-chat-settle", "conflict-agent-mismatch", "conflict-identity-live", "conflict-model-mismatch", "conflict-history-mismatch", "catalogue-lookup", "catalogue-identity", "conversation-closed", "profile-mismatch", "runtime-disposed", "request-messages", "request-model", "request-parameter", "request-user-turn", "request-transcript", "request-text-only", "request-options", "account-mode", "auth-mode", "quarantine-retry", "closed-saturated", "quarantine-saturated", "guest-quota-gate", "turn-pair", "generation-stall", "answer-count", "control", "model-trigger", "model-picker-open", "model-option-click", "new-chat-click", "composer-trial-click", "send-recovery-trial", "control-click", "turn-snapshot", "composer-visible", "model-trigger-state", "model-options-visible", "model-options-hidden", "model-option-read", "model-select-option", "model-trigger-label", "busy-state", "answer-history-text", "composer-readback", "deepseek-surface-read", "deepseek-control-click", "deepseek-toggle-empty-composer", "conflict-tab-live", "conflict-reservation-state", "conflict-retire-live", "conflict-entry-submitted", "conflict-completion-state", "conflict-compaction-rollover", "conflict-provider-mismatch", "conflict-model-unproven", "conflict-answer-count", "conflict-answer-history", "conflict-answer-shape", "conflict-surface-drift", "conflict-thread-unproven", "conflict-unspecified", "checkpoint-cas", "arena-section-unknown", "arena-snapshot-restore", "update-reload", "setup-lock", "setup-validate", "package-validate", "session-mode-pin", "composer-editable", "composer-identity", "fresh-chat-draft", "model-options-read", "model-picker-read", "model-select-read", "model-trigger-read", "new-chat-label", "provider-read", "send-enabled", "site-error-read", "deepseek-send-named-foreign", "arena-uncertain-turn", "reconcile-uncertain", "pinned-thread-drift", "pinned-tab-off-origin", "pinned-tab-navigating", "click-obstructed", "composer-obstructed", "click-native-action", "gate-dialog", "update-apply", "arena-mention-chip-precheck", "registry-lock-held", "registry-lock-corrupt", "registry-lock-untrusted", "registry-lock-create", "tab-incognito-window", "account-default-selection", "account-removed", "acl-probe-resolve-system-binary", "archive-validate", "arena-picker-row-state", "arena-picker-setsize", "arena-preflight-section", "arena-profile-binding", "bound-revalidate", "bridge-auth", "bundle-out-existing-file-check", "bundle-out-target-check", "bundle-parent-recheck", "bundle-snapshot-verify", "cached-retry", "checkpoint-capacity-prune", "checkpoint-completed-exact-retry", "checkpoint-selection", "checkpoint-validate-answer-tail", "compaction-plan-recent-tail", "compaction-record-validate", "config-migration", "config-migration-accounts-conflict", "config-migration-parse", "config-migration-shape", "diagnostics-site-check", "lifecycle-observation", "marker-read", "marker-unlink", "model-identity-evidence", "model-test-auth-verify", "model-test-claim-persist", "model-test-claim-store", "model-test-claim-validate", "model-test-probe-session", "ownership-proof-contents", "pattern-budget", "pattern-safety", "profile-root-migration", "route-parse", "tool-gate-existing-browser", "uninstall-home-unfoldable", "uninstall-pin-shallow", "uninstall-pin-unfoldable", "uninstall-preflight-alias", "uninstall-preflight-shallow-alias", "deepseek-send-stop", "deepseek-send-voice", "guest-quota", "quota-limit", "login-wall", "password-form", "sign-in-control", "sign-in-page", "tool-choice-validation", "result-validation-tool-choice-invalid", "result-validation-tool-choice-none", "result-validation-tool-choice-forced-name", "result-validation-tool-choice-required"]);const AUTH_STATES = new Set(["guest-quota", "quota-limit",  "login-wall", "password-form", "sign-in-control", "sign-in-page",
  "session-expired", "verification-required", "off-origin-redirect"]);
const QUOTA_GATES = new Set(["guest", "limit"]);
// Tab open/sign-in watch only; discovery/chat fail closed by design
// with zero models, whatever state the tab reports.
const UNSUPPORTED_SITES = new Set(["g4f", "askai", "t3-chat", "infinall"]);
const causeParts = (error) => [
  ...(ERROR_STAGES.has(error?.errorStage)
    ? [`error stage: ${error.errorStage}`] : []),
  ...(AUTH_STATES.has(error?.authState)
    ? [`auth: ${error.authState}`] : []),
  ...(QUOTA_GATES.has(error?.quotaGate)
    ? [`quota gate: ${error.quotaGate}`] : [])
];
const VERSION = /^(?:\d+\.\d+|unknown)$/;
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const STAGE = /^[a-z][a-z0-9-]{0,63}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;

// Own-property label lookup only: a site/state value of
// "constructor" or "__proto__" must never resolve through
// Object.prototype into a rendered label.
const labelOf = (labels, key) =>
  typeof key === "string" && Object.hasOwn(labels, key)
    ? labels[key] : null;
const versionOf = (value) =>
  typeof value === "string" && VERSION.test(value) ? value : "unknown";
const codeOf = (value) =>
  typeof value === "string" && CODE.test(value) ? value : null;
const stageOf = (value) =>
  typeof value === "string" && STAGE.test(value) ? value : null;
const fieldOf = (value) =>
  typeof value === "string" && FIELD.test(value) ? value : null;
// Invalid counts render as unknown, never an invented 0.
const countOf = (value) => Number.isInteger(value) && value >= 0
  && value <= 1000000 ? String(value) : "unknown";
const timeOf = (value) => typeof value === "string"
  && !Number.isNaN(Date.parse(value))
  ? new Date(value).toLocaleString() : null;

// Exact last-error line: stage and rejected field are named when
// the bridge/monitor recorded them, never guessed.
function lastErrorText(error) {
  if (!error || typeof error !== "object") return null;
  const code = codeOf(error.errorCode) || codeOf(error.code);
  if (!code) return null;
  const parts = [code];
  const site = labelOf(SITE_LABELS, error.site)
    || labelOf(SITE_LABELS, error.siteId);
  if (site) parts.push(`site: ${site}`);
  const stage = stageOf(error.stage);
  if (stage) parts.push(`stage: ${stage}`);
  const field = fieldOf(error.bridgeField) || fieldOf(error.field);
  if (field) parts.push(`field: ${field}`);
  parts.push(...causeParts(error));
  const cause = stageOf(error.cause);
  if (cause) parts.push(`cause: ${cause}`);
  const next = stageOf(error.nextAction);
  if (next) parts.push(`next: ${next}`);
  if (Number.isInteger(error.queueDepth)
      && Number.isInteger(error.queueCap)
      && error.queueDepth >= 0 && error.queueCap >= 0)
    parts.push(`queue depth ${error.queueDepth}/${error.queueCap}; `
      + "wait for a current operation to finish, then retry");
  if (Number.isInteger(error.retainedDepth)
      && Number.isInteger(error.retainedCap)
      && Number.isInteger(error.retainedChars)
      && Number.isInteger(error.retainedCharsCap)
      && error.retainedDepth >= 0 && error.retainedCap >= 0
      && error.retainedChars >= 0 && error.retainedCharsCap >= 0)
    parts.push(`retained chain ${error.retainedDepth}/`
      + `${error.retainedCap}, retained prompt chars `
      + `${error.retainedChars}/${error.retainedCharsCap}`);
  if (error.dispatched === true)
    parts.push("the turn may already be in the tab; do not resend");
  else if (error.dispatched === false)
    parts.push("nothing was dispatched");
  else if (error.dispatched === null)
    // Unknown stays unknown (cycle 42 H41-1): never rendered as
    // nothing dispatched / safe to resend.
    parts.push("dispatch state unknown; the turn may already be "
      + "in the tab; do not resend, check the site tab");
  const at = timeOf(error.timestamp) || timeOf(error.at);
  if (at) parts.push(at);
  return parts.join(" - ");
}

// Per-site content-script versions that differ from the running
// extension: a stale script left in an already-open tab after an
// update/reload. Previously probed by the worker and then
// ignored here, so this skew was invisible in the popup.
function contentVersionSkew(status) {
  const extension = versionOf(status?.extensionVersion);
  const rows = Array.isArray(status?.sites) ? status.sites : [];
  return rows
    .map((site) => ({ siteId: site?.siteId,
      version: versionOf(site?.contentExtensionVersion) }))
    .filter((entry) => entry.version !== "unknown"
      && extension !== "unknown" && entry.version !== extension);
}

function versionSkew(status) {
  const versions = [status?.extensionVersion, status?.bridge?.hostVersion,
    status?.bridge?.clientVersion,
    ...contentVersionSkew(status).map((entry) => entry.version)]
    .map(versionOf);
  const known = versions.filter((value) => value !== "unknown");
  return known.length > 1 && new Set(known).size > 1;
}

if (typeof document !== "undefined"
  && typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
  const el = (id) => document.getElementById(id);
  const row = (key, value, cls) => {
    const div = document.createElement("div");
    div.className = "row";
    const k = document.createElement("span");
    k.className = "k"; k.textContent = key;
    const v = document.createElement("span");
    v.className = cls ? `v ${cls}` : "v"; v.textContent = value;
    div.append(k, v);
    return div;
  };
  const note = (text) => {
    const p = document.createElement("p");
    p.className = "note"; p.textContent = text;
    return p;
  };
  const setMessage = (text) => { el("message").textContent = text; };

  function render(status) {
    const bridge = el("bridge");
    bridge.replaceChildren();
    const connected = status?.bridge?.connected === true;
    // Exact bridge verdict: connected-but-silent (reply
    // timeout) and host-answered failures are never rendered
    // as not-connected.
    const bridgeState = stageOf(status?.bridge?.state);
    const bridgeError = codeOf(status?.bridge?.error);
    const bridgeLabel = !connected ? "Not connected"
      : bridgeState === "reply-timeout"
        ? "Connected (reply timed out)"
        : bridgeState === "host-error"
          ? "Connected (host request failed)"
          : bridgeState === "response-invalid"
            ? "Connected (invalid reply)" : "Connected";
    bridge.append(
      row("Native host", bridgeLabel,
        connected && !bridgeError ? "ok"
          : connected ? "warn" : "bad"),
      row("Extension version",
        versionOf(status?.extensionVersion) !== "unknown"
          ? versionOf(status?.extensionVersion)
          : versionOf(chrome.runtime.getManifest?.().version)),
      row("Native host version", versionOf(status?.bridge?.hostVersion)),
      row("Client version", versionOf(status?.bridge?.clientVersion)));
    if (bridgeError) {
      const parts = [bridgeError,
        ...(ERROR_STAGES.has(status?.bridge?.errorStage)
          ? [`stage: ${status.bridge.errorStage}`] : []),
        ...(stageOf(status?.bridge?.cause)
          ? [`cause: ${status.bridge.cause}`] : []),
        ...(stageOf(status?.bridge?.nextAction)
          ? [`next: ${status.bridge.nextAction}`] : [])];
      bridge.append(note(parts.join(" - ")
        + (bridgeState === "reply-timeout"
          ? ". The native host port is open but did not answer "
            + "the popup request within 8 seconds; Refresh, and "
            + "if it repeats restart the browser once."
          : connected
            ? ". The native host is connected; this request "
              + "failed, so Refresh before re-running setup."
            : ". Keep this browser open with the extension "
              + "enabled, run the existing-browser setup once, "
              + "restart the browser once, then Refresh. Exact "
              + "steps: docs/EXISTING-BROWSER.md")));
    } else if (!connected) {
      bridge.append(note(
        "Keep this browser open with the extension enabled, run the "
        + "existing-browser setup once, restart the browser once, "
        + "then Refresh. Exact steps: docs/EXISTING-BROWSER.md"));
    } else if (versionOf(status?.bridge?.clientVersion) === "unknown") {
      bridge.append(note(
        "Client version is unknown until MaxRouter connects to this "
        + "native host once (Connect a site or run existing-browser "
        + "ping)."));
    }
    if (versionSkew(status)) {
      const staleContent = contentVersionSkew(status)
        .map((entry) => `${labelOf(SITE_LABELS, entry.siteId) || "site"} tab `
          + `content ${entry.version}`).join(", ");
      bridge.append(row("Version skew",
        `Extension ${versionOf(status?.extensionVersion)}, native host `
        + `${versionOf(status?.bridge?.hostVersion)}, client `
        + `${versionOf(status?.bridge?.clientVersion)}`
        + (staleContent ? `, ${staleContent}` : "")
        + " differ - update from the Update section below, reload "
        + "any stale site tab, then restart the browser once so "
        + "every copy matches", "warn"));
    } else if (connected
      && versionOf(status?.bridge?.hostVersion) === "unknown") {
      // Skew cannot be ruled out while a copy is unknown; say so
      // instead of implying every copy matches.
      bridge.append(note(
        "Native host version is unknown, so version skew cannot "
        + "be ruled out. Re-run the existing-browser setup, then "
        + "Refresh."));
    }

    const sites = el("sites");
    sites.replaceChildren();
    const rows = Array.isArray(status?.sites) ? status.sites : [];
    if (!rows.length) sites.append(note("Site state unavailable."));
    for (const site of rows) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = labelOf(SITE_LABELS, site?.siteId)
        || "Unknown site";
      const state = document.createElement("span");
      state.className = "state "
        + (UNSUPPORTED_SITES.has(site?.siteId) ? "warn"
          : site?.state === "ready" ? "ok"
          : site?.state === "not-open" ? "" : "warn");
      const contentVersion = versionOf(site?.contentExtensionVersion);
      const extensionVersion = versionOf(status?.extensionVersion);
      const siteCause = causeParts(site).join(", ");
      state.textContent = (labelOf(STATE_LABELS, site?.state) || "Unknown")
        + (UNSUPPORTED_SITES.has(site?.siteId)
          ? " - unsupported by design: tab/sign-in watch only, zero models, discovery/chat fail closed until a reviewed driver exists"
          : "")
        + (siteCause ? ` (${siteCause})` : "")
        + (contentVersion !== "unknown"
            && extensionVersion !== "unknown"
            && contentVersion !== extensionVersion
          ? ` (stale content ${contentVersion} - reload tab)` : "");
      li.append(name, state);
      sites.append(li);
    }

    const lastError = el("last-error");
    lastError.replaceChildren();
    const text = lastErrorText(status?.lastError);
    if (text) {
      const p = document.createElement("p");
      p.className = "mono bad"; p.textContent = text;
      lastError.append(p);
    } else {
      lastError.append(note("No recorded error."));
    }

    const monitor = el("monitor");
    monitor.replaceChildren();
    const summary = status?.monitor;
    if (!summary || typeof summary !== "object") {
      monitor.append(note(connected
        ? "Bug monitor summary unavailable."
        : "Bug monitor summary needs the native host connection."));
    } else {
      const totals = summary.totals || {};
      monitor.append(
        row("Recording", status.recordingEnabled === false
          ? "Off (MAXROUTER_BUG_MONITOR)"
          : status.recordingEnabled === true ? "On" : "unknown"),
        row("Events", countOf(totals.events)),
        row("Failures", countOf(totals.failures)),
        row("Successes", countOf(totals.successes)));
      const lastAt = timeOf(summary.lastAt);
      if (lastAt) monitor.append(row("Last event", lastAt));
      const recent = Array.isArray(summary.recent) ? summary.recent : [];
      const last = recent.at(-1);
      if (last) {
        monitor.append(row("Latest stage",
          stageOf(last.stage) || "unknown"));
      }
    }
  }

  async function refresh() {
    setMessage("");
    try {
      const status = await chrome.runtime.sendMessage(
        { type: "maxrouter-popup-status" });
      render(status);
    } catch {
      render(null);
      setMessage("Could not reach the MaxRouter background worker. "
        + "Reload the extension, then Refresh.");
    }
  }

  // Sanitized export-failure line: exact code/stage/cause/next
  // tokens only, never arbitrary error text.
  const exportErrorText = (error) =>
    /^[A-Z][A-Z0-9_]{2,63}( - (stage|cause|next): [a-z][a-z0-9-]{0,63}| - bridge connected)*$/
      .test(error?.message || "") ? error.message
      : "EXISTING_BROWSER_POPUP_EXPORT_FAILED";

  async function exportText() {
    const bundle = await chrome.runtime.sendMessage(
      { type: "maxrouter-popup-export" });
    if (!bundle || bundle.ok !== true || !bundle.export) {
      const parts = [codeOf(bundle?.error)
          || "EXISTING_BROWSER_POPUP_EXPORT_FAILED",
        ...(ERROR_STAGES.has(bundle?.errorStage)
          ? [`stage: ${bundle.errorStage}`] : []),
        ...(stageOf(bundle?.cause) ? [`cause: ${bundle.cause}`] : []),
        ...(stageOf(bundle?.nextAction)
          ? [`next: ${bundle.nextAction}`] : []),
        ...(bundle?.bridgeConnected === true
          ? ["bridge connected"] : [])];
      throw new Error(parts.join(" - "));
    }
    return JSON.stringify(bundle.export, null, 2);
  }

  el("refresh").addEventListener("click", () => { void refresh(); });
  el("copy").addEventListener("click", async () => {
    try {
      const text = await exportText();
      try {
        await navigator.clipboard.writeText(text);
        setMessage("Sanitized bug export copied. Send only that text; "
          + "it contains no cookies, tokens or message text.");
      } catch {
        // No clipboard permission is requested: show the exact text
        // for a manual copy instead.
        const fallback = el("fallback");
        fallback.value = text;
        fallback.style.display = "block";
        fallback.select();
        setMessage("Copy the selected sanitized bug export manually.");
      }
    } catch (error) {
      setMessage(`Bug export failed: ${exportErrorText(error)}. `
        + "Check the bridge status above, then try again.");
    }
  });
  el("download").addEventListener("click", async () => {
    try {
      const text = await exportText();
      const url = URL.createObjectURL(
        new Blob([text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "maxrouter-popup-bug-export.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setMessage("Sanitized bug export downloaded. Send only that "
        + "file; it contains no cookies, tokens or message text.");
    } catch (error) {
      setMessage(`Bug export failed: ${exportErrorText(error)}. `
        + "Check the bridge status above, then try again.");
    }
  });

  void refresh();
}

// Fixture seam for unit tests; the popup page ignores it.
globalThis.MaxRouterPopup = { lastErrorText, versionSkew,
  contentVersionSkew, versionOf };
