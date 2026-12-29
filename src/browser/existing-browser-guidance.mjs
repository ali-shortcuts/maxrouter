// Plain English guidance for existing-browser mode (owner rule
// 2026-12-23: the repository is English-only; chat with the owner
// stays in his language, repo text does not).
//
// Pure text only: no I/O, no launching, no reading of cookies,
// tokens, passwords or page content. Every function names the ONE
// next step, keeps the one already-open browser (site as a tab,
// never a second browser), and never echoes an unvalidated value:
// site IDs are allowlisted by shape, paths/commands come from the
// setup code itself, and error codes are matched against a closed
// set. Human verification, sign-in and Terms stay manual in the tab.
import { dispatchRiskOf, provenNotDispatched }
  from "./cli-errors.mjs"

const browserName = (browser) =>
  browser === "edge" ? "Microsoft Edge" : "Google Chrome"
const safeSiteId = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
    ? value : null
const safeText = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 2000
    && !/[\u0000-\u001f\u007f]/.test(value) ? value : null

/**
 * After `existing-browser setup` succeeds. On Windows the registry
 * file and a FULL browser restart are the two steps owners miss:
 * closing one window while the browser keeps running in the
 * background does not register the native host. The ping command is
 * the full-path form because `maxrouter` need not be on PATH.
 */
export function existingBrowserSetupGuidance({
  browser = "chrome", platform = process.platform,
  registryFile = null, pingCommand = null
} = {}) {
  const name = browserName(browser)
  const reg = platform === "win32" ? safeText(registryFile) : null
  const ping = safeText(pingCommand)
    ?? "maxrouter existing-browser ping"
  const enSteps = [
    ...(reg ? [`Double-click this file once and confirm Yes: ${reg}`] : []),
    `Fully close ${name} (all windows) and reopen it, then keep that one browser open. Do not open a second browser.`,
    platform === "win32"
      ? `In PowerShell, run: ${ping}`
      : `In a terminal, run: ${ping}`,
    "Do not move or delete the MaxRouter folder; if it moves, run setup again."
  ]
  return ["Plain guide (next steps):",
    ...enSteps.map((step, i) => `${i + 1}. ${step}`),
    "Sign-in and \"Verify you are human\" are always yours to do in that tab; no cookie or password is read."].join("\n")
}

/**
 * One plain summary after the JSON of ping/open/state, so the owner
 * does not have to decode raw JSON to learn the next step. Handles
 * the version-skew field when a newer bridge reports it.
 *
 * Ok/dispatch truth outranks the tab state (cycle 57 H56-12): a
 * result that failed (ok:false), or whose dispatch stamps in any
 * bag prove a turn was dispatched or leave dispatch unknown, is
 * never summarised as ready/connected or "nothing was dispatched"
 * -- that false green invites a duplicate send. Ready/connected
 * is claimed only on ok:true with no dispatch risk, and a
 * nothing-dispatched claim only on a proven not-dispatched stamp.
 */
export function existingBrowserResultGuidance(command, result) {
  const state = typeof result?.state === "string" ? result.state : "unknown"
  const siteId = safeSiteId(result?.siteId)
  const site = siteId ?? "site"
  const risk = result && typeof result === "object"
    ? dispatchRiskOf(result, null) : null
  const provenNot = provenNotDispatched(result)
  const errorCode = typeof result?.error === "string"
    && /^[A-Z][A-Z0-9_]{2,63}$/.test(result.error) ? result.error : null
  const innerStage = typeof result?.innerStage === "string"
    && /^[a-z][a-z0-9-]{0,63}$/.test(result.innerStage)
    ? result.innerStage : null
  const where = innerStage ? ` at inner stage ${innerStage}` : ""
  const skew = result?.versionSkew === true
    ? " The extension and the program are also different versions: both must come from the same folder (Load unpacked this copy's extension folder again, re-run setup, fully close and reopen the browser once)."
    : ""
  let en
  if (risk) {
    en = risk === "dispatched"
      ? `Do not resend this turn: dispatch was attempted${where} and the turn may already have reached the ${site} tab${errorCode ? ` (${errorCode})` : ""}, whatever the tab state above says. Check the ${site} tab in your already-open browser first, and only send a new deliberate message after the tab proves no turn landed.${skew}`
      : `Do not resend this turn blindly: the dispatch state is unknown${where}, so the turn may already have reached the ${site} tab${errorCode ? ` (${errorCode})` : ""}, whatever the tab state above says. Check the ${site} tab in your already-open browser first, and only send a new deliberate message after the tab proves no turn landed.${skew}`
  } else if (result?.versionSkew === true) {
    en = "The extension and the program are different versions. Both must come from the same folder: Load unpacked the extension folder of this copy again, re-run setup, then fully close and reopen the browser once."
  } else if (command === "ping" && result?.ok === true) {
    en = "Connected. Keep that one browser open and Connect the site in Magpie; the site opens as a tab in the same browser."
  } else if (state === "challenge" || result?.guidance === "manual-verification") {
    en = `Complete "Verify you are human" yourself in the ${site} tab. MaxRouter never clicks it; then Connect again.`
  } else if (state === "login-required" || result?.guidance === "manual-sign-in") {
    en = `Sign in yourself in the ${site} tab (the site's own Google button too, by hand). No cookie is needed or read; then Connect again.`
  } else if (state === "terms-required" || result?.guidance === "manual-terms") {
    en = `Review and accept the website Terms yourself in the ${site} tab. MaxRouter never clicks them; then Connect again.`
  } else if (result?.ok === false) {
    en = `This command did not succeed${errorCode ? ` (${errorCode})` : ""}${where}, so the ${site} tab is not proven ready${provenNot ? "; nothing was dispatched by this command" : ""}. Look at the ${site} tab in your already-open browser, keep the MaxRouter extension enabled there, then run: maxrouter existing-browser ${siteId ? `state ${siteId}` : "ping"}`
  } else if (state === "rate-limited" || result?.guidance === "quota-reset") {
    en = `The ${site} usage quota is reached. Wait for it to reset or sign in yourself in the ${site} tab; then Connect again.${provenNot ? " Nothing was dispatched." : ""}`
  } else if (state === "reload-required"
    || result?.guidance === "reload-tab") {
    en = `Reload the ${site} tab once in the same browser (it was open while the MaxRouter extension updated), then Connect again${provenNot ? "; nothing was dispatched" : ""}.`
  } else if (state === "not-open" || result?.guidance === "open-tab") {
    en = siteId
      ? `The ${site} tab is not open yet. Run: maxrouter existing-browser open ${siteId}`
      : "The site tab is not open yet; open it first with existing-browser open."
  } else if (state === "ready" && result?.ok === true) {
    en = `The ${site} tab is ready. Keep that one browser open and continue in Magpie.`
  } else if (state === "ready") {
    en = `The ${site} tab is not proven ready yet: this result does not carry a successful ok${where}. Look at the tab in the same browser, then run: maxrouter existing-browser ${siteId ? `state ${siteId}` : "ping"}`
  } else {
    en = `The ${site} tab state is not clear yet. Wait a few seconds, look at the tab in the same browser, and run state again${provenNot ? "; nothing was resent" : ""}.`
  }
  return `Plain guide: ${en}`
}

/**
 * Doctor's first-step summary: the existing-browser next step must
 * not be buried under eight readiness blocks.
 */
export function existingBrowserDoctorGuidance(siteIds) {
  const sites = [...new Set((Array.isArray(siteIds) ? siteIds : [])
    .map(safeSiteId).filter(Boolean))]
  if (!sites.length) return ""
  return [
    `Plain guide: site(s) ${sites.join(", ")} run as a tab in your one already-open browser (never a second browser). If Connect fails: extension enabled in that same browser, setup run once, on Windows the .reg file confirmed with Yes, browser fully closed and reopened once, then run: maxrouter existing-browser ping`
  ].join("\n")
}

const FAILURE_CODES = new Set([
  "EXISTING_BROWSER_NOT_SET_UP", "EXISTING_BROWSER_NOT_CONNECTED",
  "EXISTING_BROWSER_UNAUTHORIZED", "EXISTING_BROWSER_TIMEOUT"
])
/** Checklist appended to the exact bridge-failure errors. */
export function existingBrowserFailureGuidance(code) {
  if (!FAILURE_CODES.has(code)) return ""
  return [
    "Plain guide: keep only one browser open (the Chrome or Edge that holds the MaxRouter extension) and check in order: 1) extension enabled; 2) setup run for that same browser; 3) on Windows the .reg file confirmed with Yes; 4) browser fully closed and reopened once after setup. Do not open a second browser, and never send a cookie or password."
  ].join("\n")
}

/**
 * First-run NOT_SET_UP guidance (owner live defect 2026-12-23: every
 * site showed a long English paragraph with no folder path and he was
 * stuck). Short, exact extension folder on THIS
 * machine, and ONE command: the guided Windows helper. Chrome/Edge
 * cannot install the extension by themselves; Load unpacked stays a
 * manual step the helper walks through.
 */
export function existingBrowserNotSetUpGuidance({
  extensionFolder = null, helperScript = null
} = {}) {
  const folder = safeText(extensionFolder) ?? "extension"
  const helper = safeText(helperScript)
  const command = helper
    ? `powershell -ExecutionPolicy Bypass -File '${helper.replaceAll("'", "''")}' -Browser chrome`
    : "scripts/setup-windows.ps1 -Browser chrome"
  return [
    "One-time setup is not done; no second window was opened. Next step only:",
    `run in PowerShell: ${command} (use -Browser edge for Edge).`,
    `Extension folder: ${folder}. The browser cannot install it for you; the helper guides the manual Load unpacked step.`,
    "If Node.js is missing, the helper offers to install it (winget install --id OpenJS.NodeJS.LTS -e)."
  ].join("\n")
}
