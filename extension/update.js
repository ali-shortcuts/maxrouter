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
    "The downloaded package is not MaxRouter at the expected "
    + "version, so nothing was changed.",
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
    + "run the existing-browser ping to check the bridge."
};

function render(state) {
  const busy = state?.busy === true;
  checkButton.disabled = busy;
  applyButton.disabled = busy;
  applyButton.hidden = !(state?.state === "update-available");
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
  if (!state || state.ok !== true) {
    statusEl.textContent = "Update check failed.";
    detailEl.textContent =
      ERROR_TEXT[state?.error] || ERROR_TEXT.SELF_UPDATE_FAILED;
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
  } else {
    statusEl.textContent = "MaxRouter is up to date.";
    detailEl.textContent =
      `Version ${state.currentVersion} is the latest release.`;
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
