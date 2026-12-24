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
  "rate-limited": "Usage quota reached in tab", loading: "Loading",
  unknown: "Unknown", "not-open": "Tab not open",
  "reload-required": "Reload the site tab (extension updated)"
};
// Exact-cause closed enums (mirroring the content script): the
// popup renders them only when they match exactly, never as
// free text from a reply.
const ERROR_STAGES = new Set(["click-target", "click-forbidden", "composer-fill", "picker-already-open", "picker-trigger", "picker-open", "picker-discover", "picker-select", "picker-select-settle", "arena-mode-trigger", "arena-mode-value", "arena-mode-option", "arena-mode-settle", "arena-modality-trigger", "arena-modality-option", "arena-modality-settle", "arena-picker-dialog", "arena-picker-trigger", "arena-picker-open", "arena-picker-search", "arena-discover", "arena-select", "arena-picker-close", "arena-prepare", "deepseek-composer", "deepseek-toggles", "deepseek-unnamed-buttons", "deepseek-verify-selection", "deepseek-toggle-settle", "deepseek-toggle-state", "deepseek-select-state", "composer", "catalogue-validate", "send"]);
const AUTH_STATES = new Set(["guest-quota", "quota-limit",
  "login-wall", "password-form", "sign-in-control", "sign-in-page",
  "session-expired", "off-origin-redirect"]);
const QUOTA_GATES = new Set(["guest", "limit"]);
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
  if (error.dispatched === true)
    parts.push("the turn may already be in the tab; do not resend");
  else if (error.dispatched === false)
    parts.push("nothing was dispatched");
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
    bridge.append(
      row("Native host", connected ? "Connected" : "Not connected",
        connected ? "ok" : "bad"),
      row("Extension version",
        versionOf(status?.extensionVersion) !== "unknown"
          ? versionOf(status?.extensionVersion)
          : versionOf(chrome.runtime.getManifest?.().version)),
      row("Native host version", versionOf(status?.bridge?.hostVersion)),
      row("Client version", versionOf(status?.bridge?.clientVersion)));
    if (!connected) {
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
        + (site?.state === "ready" ? "ok"
          : site?.state === "not-open" ? "" : "warn");
      const contentVersion = versionOf(site?.contentExtensionVersion);
      const extensionVersion = versionOf(status?.extensionVersion);
      const siteCause = causeParts(site).join(", ");
      state.textContent = (labelOf(STATE_LABELS, site?.state) || "Unknown")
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

  async function exportText() {
    const bundle = await chrome.runtime.sendMessage(
      { type: "maxrouter-popup-export" });
    if (!bundle || bundle.ok !== true || !bundle.export)
      throw new Error(codeOf(bundle?.error)
        || "EXISTING_BROWSER_POPUP_EXPORT_FAILED");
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
      setMessage(`Bug export failed: ${codeOf(error?.message)
        || "EXISTING_BROWSER_POPUP_EXPORT_FAILED"}. Check the bridge `
        + "status above, then try again.");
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
      setMessage(`Bug export failed: ${codeOf(error?.message)
        || "EXISTING_BROWSER_POPUP_EXPORT_FAILED"}. Check the bridge `
        + "status above, then try again.");
    }
  });

  void refresh();
}

// Fixture seam for unit tests; the popup page ignores it.
globalThis.MaxRouterPopup = { lastErrorText, versionSkew,
  contentVersionSkew, versionOf };
