// MaxRouter self-update popup section.
//
// This file owns only the update UI. It never talks to the network:
// Check / Update are messages to the background worker, which asks
// the native host over the existing native-messaging bridge. The
// native host checks the pinned GitHub release, downloads and
// verifies it, replaces the install files with a rollback backup,
// and the background worker then reloads the extension and
// re-checks, so the version shown here after an update is the
// version actually running. An unpacked extension cannot use
// Chrome Web Store silent updates; this is the honest equivalent,
// and every future MaxRouter release appears here the same way.
//
// Integration point for the popup/monitor lane: keep the
// #maxrouter-update section in popup.html and this script tag;
// nothing else in the popup needs to know about updates.
"use strict";
const statusEl = document.getElementById("maxrouter-update-status");
const detailEl = document.getElementById("maxrouter-update-detail");
const checkButton = document.getElementById("maxrouter-update-check");
const applyButton = document.getElementById("maxrouter-update-apply");
// The running extension version is shown in the Bridge section
// (popup.js); there is no #maxrouter-version element here.

const ERROR_TEXT = {
  SELF_UPDATE_RATE_LIMITED:
    "GitHub is rate-limiting update checks from this network "
    + "right now. Wait a few minutes, then check again; "
    + "nothing is wrong with your install.",
  SELF_UPDATE_CHECK_FAILED:
    "Could not reach GitHub to check for updates. "
    + "Check your internet connection, then try again.",
  SELF_UPDATE_RELEASE_INVALID:
    "The latest MaxRouter release does not match the expected "
    + "shape, so nothing was downloaded.",
  SELF_UPDATE_DIGEST_UNAVAILABLE:
    "The latest release has no published checksum to verify "
    + "against, so the update was refused.",
  SELF_UPDATE_SIZE_MISMATCH:
    "The downloaded update did not match its published size, "
    + "so nothing was changed.",
  SELF_UPDATE_SBOM_INVALID:
    "The update's component list did not match this release, "
    + "so nothing was changed.",
  SELF_UPDATE_DIGEST_MISMATCH:
    "The downloaded update did not match its published checksum, "
    + "so nothing was changed.",
  SELF_UPDATE_DOWNLOAD_TOO_LARGE:
    "The downloaded update was larger than the safety limit, "
    + "so nothing was changed.",
  SELF_UPDATE_ARCHIVE_INVALID:
    "The downloaded update archive was not a safe MaxRouter "
    + "package, so nothing was changed.",
  SELF_UPDATE_PACKAGE_INVALID:
    "The downloaded package is not a complete MaxRouter release "
    + "at the expected version (files it references are missing, "
    + "empty or unparseable), so nothing was changed and the "
    + "previous version is intact. Do not retry this release; "
    + "update to a later, complete release instead.",
  SELF_UPDATE_PERMISSION_EXPANSION:
    "The downloaded release would expand the extension "
    + "permissions beyond what this install already grants, so "
    + "nothing was changed and the previous version is intact. "
    + "Do not retry this release; update to a later release with "
    + "the same or narrower permissions, or re-run the "
    + "existing-browser setup to review a wider set manually.",
  SELF_UPDATE_INSTALL_INVALID:
    "The MaxRouter install folder could not be verified. "
    + "Re-run the existing-browser setup, then try again.",
  SELF_UPDATE_NOT_NEWER:
    "No newer MaxRouter release is available.",
  SELF_UPDATE_IN_PROGRESS:
    "An update is already in progress. Wait for it to finish.",
  SELF_UPDATE_APPLY_FAILED:
    "The update failed part-way and the previous version was "
    + "restored automatically.",
  SELF_UPDATE_INCOMPLETE_APPLY:
    "A previous MaxRouter update did not finish applying, so "
    + "this install may mix old and new files and is not up to "
    + "date. Click Update now to repair it by applying the "
    + "complete release again; if that fails, re-extract the "
    + "complete release from GitHub over this folder and re-run "
    + "the existing-browser setup.",
  SELF_UPDATE_ROLLBACK_FAILED:
    "The update failed and automatic restore also failed. "
    + "A backup of the previous version is kept in the MaxRouter "
    + "config folder under updates/; re-running setup restores "
    + "the bridge.",
  SELF_UPDATE_REQUEST_INVALID:
    "The update request was refused as invalid.",
  SELF_UPDATE_DOWNLOAD_REFUSED:
    "The update download was refused because it did not come "
    + "from the pinned MaxRouter release location. Nothing was "
    + "changed; check again later.",
  SELF_UPDATE_APPLY_TIMEOUT:
    "The update is taking longer than expected and may still "
    + "finish. Do not click Update again; wait, then reopen "
    + "this popup to see the running version.",
  SELF_UPDATE_CHECK_TIMEOUT:
    "The update check timed out; the bridge may still answer. "
    + "Wait, then reopen this popup or check again.",
  SELF_UPDATE_FAILED:
    "The update check failed. Try again; if it keeps failing, "
    + "run the existing-browser ping to check the bridge.",
  SELF_UPDATE_STATE_UNKNOWN:
    "The native host returned an update status this extension "
    + "does not recognize, so the update state is unknown; "
    + "this is not proof MaxRouter is up to date. Click Check "
    + "again; if it repeats, re-run the existing-browser setup "
    + "so the extension and native host copies match, then "
    + "check again."
};

// The status is validated again at this rendering boundary: only
// the four known states, each with its version fields, may
// render as a verdict. An unknown/malformed state (or version)
// renders as exact unknown status with the field, the received
// value and the next step, never as up to date, and never offers
// the Update button.
const KNOWN_UPDATE_STATES = new Set(["up-to-date",
  "update-available", "ahead-of-release", "updated"]);
const UPDATE_VERSION = /^\d+\.\d+$/;
function updateStateProblem(state) {
  if (!state || typeof state !== "object" || Array.isArray(state))
    return { field: "state", received: "missing" };
  if (state.ok === false)
    return typeof state.error === "string"
      && /^SELF_UPDATE_[A-Z_]+$/.test(state.error)
      ? null : { field: "error",
          received: describeReceived(state.error) };
  if (state.ok !== true)
    return { field: "ok", received: describeReceived(state.ok) };
  if (!KNOWN_UPDATE_STATES.has(state.state))
    return { field: "state", received: describeReceived(state.state) };
  const versionFields = state.state === "updated"
    ? ["fromVersion", "toVersion"]
    : ["currentVersion", "latestVersion"];
  const badField = versionFields.find((field) =>
    typeof state[field] !== "string"
    || !UPDATE_VERSION.test(state[field]));
  return badField ? { field: badField,
    received: describeReceived(state[badField]) } : null;
}
function describeReceived(value) {
  return typeof value === "string"
    ? `"${value.slice(0, 64)}"`
    : value === null ? "null" : typeof value;
}
function renderUnknownUpdateStatus(state, problem) {
  statusEl.textContent = "Update status unknown.";
  const detail = state?.detail;
  const expected = Array.isArray(detail?.expectedStates)
    ? detail.expectedStates.join(", ")
    : [...KNOWN_UPDATE_STATES].join(", ");
  detailEl.textContent =
    `Where: popup update-status rendering`
    + (detail?.stage ? ` (${detail.stage})` : "")
    + `. Why: field "${problem.field}" received `
    + `${problem.received}; expected one of: ${expected}, each `
    + "with its version fields. This is not proof MaxRouter is "
    + "up to date. Next step: "
    + (typeof detail?.nextStep === "string" && detail.nextStep
      ? detail.nextStep
      : "click Check again; if it repeats, re-run the "
        + "existing-browser setup so the extension and native "
        + "host copies match, then check again.");
}

function render(state) {
  const busy = state?.busy === true;
  const problem = busy ? null : updateStateProblem(state);
  checkButton.disabled = busy;
  applyButton.disabled = busy;
  // An incomplete previous apply (H69-9) also offers Update:
  // applying the complete release again is the repair.
  applyButton.hidden = busy || problem !== null
    || (state?.state !== "update-available"
      && state?.error !== "SELF_UPDATE_INCOMPLETE_APPLY");
  if (busy) {
    statusEl.textContent = state.action === "apply"
      ? "Updating MaxRouter…"
      : "Checking for updates…";
    detailEl.textContent = state.action === "apply"
      ? "Downloading, verifying and installing. "
        + "The extension reloads itself when done."
      : "";
    return;
  }
  if (problem) {
    renderUnknownUpdateStatus(state, problem);
    return;
  }
  if (state.error === "SELF_UPDATE_STATE_UNKNOWN") {
    renderUnknownUpdateStatus(state, { field:
      typeof state.detail?.field === "string"
        ? state.detail.field : "state",
      received: state.detail?.receivedState == null
        && typeof state.detail?.receivedStateType === "string"
        ? state.detail.receivedStateType
        : describeReceived(state.detail?.receivedState) });
    return;
  }
  if (state.ok !== true) {
    statusEl.textContent = "Update check failed.";
    detailEl.textContent = ERROR_TEXT[state.error]
      || `The update check failed with unrecognized error `
        + `code ${describeReceived(state.error)} at the native `
        + "host update reply. Next step: click Check again; if "
        + "it repeats, re-run the existing-browser setup so the "
        + "extension and native host copies match.";
    // A completeness refusal names the exact package-relative
    // files that were missing/empty/unparseable in the release.
    const innerStage = state?.detail?.innerStage;
    if (typeof innerStage === "string"
        && /^[a-z][a-z0-9-]{0,63}$/.test(innerStage))
      detailEl.textContent += ` Inner stage: ${innerStage}.`;
    const problems = state?.detail?.problems;
    if (Array.isArray(problems) && problems.length) {
      detailEl.textContent += " Problem files: " + problems
        .map((problem) => `${problem.path} (${problem.kind}`
          + (problem.referencedBy
            ? `, referenced by ${problem.referencedBy}` : "")
          + ")")
        .join("; ") + ".";
    }
    return;
  }
  if (state.state === "update-available") {
    statusEl.textContent =
      `MaxRouter ${state.latestVersion} is available.`;
    detailEl.textContent =
      `You are running ${state.currentVersion}. `
      + "Click Update now; the extension reloads itself and "
      + "your sign-ins and tabs are untouched.";
  } else if (state.state === "updated") {
    statusEl.textContent =
      `Updated to MaxRouter ${state.toVersion}.`;
    detailEl.textContent =
      "Reloading the extension to finish; reopen this popup "
      + "to confirm the new version.";
  } else if (state.state === "ahead-of-release") {
    statusEl.textContent =
      `You are running ${state.currentVersion}, newer than the `
      + `latest release (${state.latestVersion}).`;
    detailEl.textContent = "Nothing to update.";
  } else if (state.state === "up-to-date") {
    statusEl.textContent = "MaxRouter is up to date.";
    detailEl.textContent =
      `Version ${state.currentVersion} is the latest release.`;
  } else {
    // Unreachable after updateStateProblem; kept fail-closed so
    // no future state can fall through to an up-to-date verdict.
    renderUnknownUpdateStatus(state, { field: "state",
      received: describeReceived(state.state) });
  }
}

async function send(type) {
  render({ busy: true, action: type.endsWith("apply") ? "apply" : "check" });
  try {
    render(await chrome.runtime.sendMessage({ type }));
  } catch {
    render({ ok: false, error: "SELF_UPDATE_FAILED" });
  }
}
checkButton.addEventListener("click",
  () => void send("maxrouter-update-check"));
applyButton.addEventListener("click",
  () => void send("maxrouter-update-apply"));
// Opening the popup always checks, so a new release is visible
// here (and on the toolbar badge) without any other step.
void send("maxrouter-update-check");
